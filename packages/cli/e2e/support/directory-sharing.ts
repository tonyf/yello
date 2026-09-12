import { expect } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { readDirectorySharing } from "../../src/lib/directory-sharing";
import { closeRegistration, readRegistration } from "../../src/lib/hooks/registration";
import type { CliE2EHarness } from "./harness";

type SharingResult = {
	agent: { id: string; kind: string; visibility: string; organizationId: string | null };
	directoryDefault: { question: string; saveCommand: string };
};

export async function exerciseDirectorySharing(harness: CliE2EHarness) {
	const sql = new SQL(harness.databaseUrl);
	const folder = join(harness.temporaryRoot, "sharing-defaults");
	mkdirSync(folder);
	const directory = realpathSync(folder);
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));
	const hosts = ["sharing-first", "sharing-public", "sharing-org"].map((id) => ({ id, native: fakeCodexServer(id) }));
	const context = { CODEX_THREAD_ID: "sharing-first", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };

	const run = async <T>(args: string[]) => {
		const result = await harness.alice.run(args, { env: context });
		expect(result.exitCode, result.stderr || result.stdout).toBe(0);

		return (result.json as { data: T }).data;
	};

	const approveVisibility = async (args: string[], capabilities: string[]) => {
		const command = harness.alice.spawn(args, { env: context });

		const event = (await command.readJsonLine(
			(value) =>
				!!value &&
				typeof value === "object" &&
				"type" in value &&
				value.type === "agent.visibility.approval_required",
			30000,
		)) as { data: { userCode: string; verificationUriComplete: string } };

		const agentId = new URL(event.data.verificationUriComplete).searchParams.get("agent_id");

		if (!agentId) throw new Error("Missing approval agent ID");
		await harness.aliceHuman.previewAgentApproval(agentId, event.data.userCode);
		await harness.aliceHuman.approveCapabilities(agentId, event.data.userCode, capabilities);
		const result = await command.waitForExit();
		expect(result.exitCode, result.stderr).toBe(0);
		const last = result.stdout.trim().split("\n").at(-1)!;

		return (JSON.parse(last) as { data: SharingResult }).data;
	};

	const start = async (index: number) => {
		const host = hosts[index];

		if (!host) throw new Error("Unknown sharing test host");

		const result = await harness.alice.run(
			["hooks", "session-start", "--via", "codex", "--native-socket", host.native.path],
			{
				input: JSON.stringify({ hook_event_name: "SessionStart", session_id: host.id, cwd: directory }),
			},
		);

		expect(result.exitCode, result.stderr).toBe(0);

		const output = (result.json as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput
			.additionalContext;

		expect(output).toContain("Yello: ready.");
		const record = storage.getStartup(`codex:${host.id}`);

		if (!record?.identity) throw new Error("Sharing hook did not create an identity");

		const [profile] =
			await sql`SELECT id, kind, visibility, organization_id FROM agent_profile WHERE id=${record.identity.profileId}`;

		return { record, profile, output };
	};

	try {
		const org = await harness.aliceHuman.createOrganization("Hook sharing", `hook-sharing-${harness.runId}`);
		const first = await start(0);
		expect(first.profile).toMatchObject({ kind: "ephemeral", visibility: "private", organization_id: null });
		expect(first.output).toContain("native question tool");
		expect(readDirectorySharing(directory).sharing).toBeNull();
		const inspected = await run<{ organizations: Array<{ id: string; name: string }> }>(["agent", "visibility"]);
		expect(inspected.organizations).toContainEqual({ id: org.id, name: org.name });
		const published = await approveVisibility(["agent", "visibility", "--visibility", "public"], ["profile:publish"]);
		expect(published.agent).toMatchObject({ id: first.profile.id, kind: "ephemeral", visibility: "public" });
		expect(published.directoryDefault.question).toContain("all new chats");
		expect(published.directoryDefault.saveCommand).toContain(directory);
		// Declining requires no write; only the next explicit save affects future threads.
		expect(readDirectorySharing(directory).sharing).toBeNull();
		await run(["agent", "defaults", "--directory", directory, "--visibility", "public"]);
		expect((await start(1)).profile).toMatchObject({
			kind: "ephemeral",
			visibility: "public",
			organization_id: null,
		});

		const orgSharing = await approveVisibility(
			["agent", "visibility", "--visibility", "organization", "--organization", org.id],
			["profile:share"],
		);

		expect(orgSharing.agent).toMatchObject({
			id: first.profile.id,
			kind: "ephemeral",
			visibility: "organization",
			organizationId: org.id,
		});
		expect(readDirectorySharing(directory).sharing?.visibility).toBe("public");
		await run([
			"agent",
			"defaults",
			"--directory",
			directory,
			"--visibility",
			"organization",
			"--organization",
			org.id,
		]);
		expect((await start(2)).profile).toMatchObject({
			kind: "ephemeral",
			visibility: "organization",
			organization_id: org.id,
		});
		const resumed = await start(1);
		expect(resumed.profile.visibility).toBe("public");
		expect(resumed.output).not.toContain("No folder sharing default");
		expect(storage.getAssignment(first.record.contextKey)?.revision).toBe(first.record.assignmentRevision);

		const denied = await harness.alice.run(
			["agent", "visibility", "--visibility", "organization", "--organization", crypto.randomUUID()],
			{ env: context },
		);

		expect(denied.exitCode).toBe(1);
		expect(readDirectorySharing(directory).sharing).toEqual({ visibility: "organization", organizationId: org.id });
		expect((await start(0)).profile.visibility).toBe("organization");

		for (const { native } of hosts) expect(native.requests.some(({ method }) => method === "turn/start")).toBe(false);
	} finally {
		for (const { id, native } of hosts) {
			try {
				const path = storage.getNativeAttachment(`codex:${id}`)?.connection.registration;

				if (path) await closeRegistration(readRegistration(path));
			} catch {
				/* The connector may already have closed. */
			}

			native.close();
		}

		await sql.close();
	}
}
