import { expect } from "bun:test";
import { join } from "node:path";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration, verifyRegistration } from "../../src/lib/hooks/registration";
import { exerciseDirectorySharing } from "./directory-sharing";
import { exerciseDiscoveryScheduling } from "./discovery-scheduling";
import type { CliE2EHarness } from "./harness";
import { exerciseSessionDelivery } from "./session-delivery";

export async function exerciseSessionHooks(harness: CliE2EHarness) {
	const sql = harness.sql;
	const first = fakeCodexServer("hook-one");
	const second = fakeCodexServer("hook-two");
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "state.json"));
	// The previous journey deletes a profile. Wait for its durable background storage cleanup
	// before attributing any new S2 traffic to session startup.
	const cleanupDeadline = Date.now() + 45_000;

	while ((await sql`SELECT count(*)::int AS count FROM agent_event_inbox_deletion`)[0].count > 0) {
		if (Date.now() >= cleanupDeadline) throw new Error("Prior profile inbox cleanup did not finish");
		await Bun.sleep(100);
	}

	const beforeS2 = [...harness.storageRequestLogs()];
	const before = await sql`SELECT count(*)::int AS count FROM agent_auth`;
	const beforeChats = await sql`SELECT count(*)::int AS count FROM chat`;

	const hook = async (sessionId: string, socket: string, source: string) => {
		const result = await harness.alice.run(["hooks", "session-start", "--via", "codex", "--native-socket", socket], {
			input: JSON.stringify({
				hook_event_name: "SessionStart",
				session_id: sessionId,
				cwd: harness.temporaryRoot,
				source,
			}),
			env: {
				CODEX_THREAD_ID: "inherited-parent",
				CLAUDE_CODE_SESSION_ID: "also-inherited",
				YELLO_AGENT_SESSION: "parent-alias",
			},
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stderr).toBe("");

		const output = result.json as {
			systemMessage?: string;
			hookSpecificOutput: { hookEventName: string; additionalContext: string };
		};

		expect(Object.keys(output).filter((key) => key !== "systemMessage")).toEqual(["hookSpecificOutput"]);
		expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");

		return output;
	};

	try {
		const missingLogin = await hook("hook-one", first.path, "startup");
		expect(missingLogin.systemMessage).toContain(`Run ${harness.executable} login`);
		expect(missingLogin.hookSpecificOutput.additionalContext).toBe("");
		const login = harness.alice.spawn(["login", "--headless"]);

		const event = (await login.readJsonLine(
			(value) => !!value && typeof value === "object" && "type" in value && value.type === "login.approval_required",
			30000,
		)) as { data: { userCode: string } };

		await harness.aliceHuman.approveDevice(event.data.userCode);
		expect((await login.waitForExit()).exitCode).toBe(0);

		const initial = await Promise.all([
			hook("hook-one", first.path, "startup"),
			hook("hook-one", first.path, "resume"),
		]);

		for (const output of initial) {
			expect(output.hookSpecificOutput.additionalContext, JSON.stringify(output)).toContain(
				"Yello session context.",
			);
			expect(output.systemMessage).toBeUndefined();
		}

		const record = storage.getStartup("codex:hook-one");
		const attachment = storage.getNativeAttachment("codex:hook-one");

		if (!record?.identity || !attachment) throw new Error("Hook did not save its selected identity and connection");
		expect(storage.getAssignment("codex:inherited-parent")).toBeNull();
		const compacted = await hook("hook-one", first.path, "compact");
		expect(compacted.hookSpecificOutput.additionalContext).toContain(record.identity.handle);
		expect(compacted.hookSpecificOutput.additionalContext).not.toMatch(/delivery status|native question tool/);
		expect(storage.getStartup(record.contextKey)?.sharingQuestionOffered).toBeUndefined();
		expect(storage.getStartup("codex:hook-one")?.assignmentRevision).toBe(record.assignmentRevision);
		expect(storage.getNativeAttachment("codex:hook-one")?.connection).toEqual(attachment.connection);
		const registration = readRegistration(attachment.connection.registration);
		expect((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state).toBe("ready");
		const [profile] = await sql`SELECT kind, visibility FROM agent_profile WHERE id=${record.identity.profileId}`;
		expect(profile).toEqual({ kind: "ephemeral", visibility: "private" });
		expect((await hook("hook-two", second.path, "startup")).hookSpecificOutput.additionalContext).toContain(
			"Yello session context.",
		);
		const other = storage.getStartup("codex:hook-two");
		expect(other?.identity?.agentId).not.toBe(record.identity.agentId);
		expect((await sql`SELECT count(*)::int AS count FROM agent_auth`)[0].count - before[0].count).toBe(2);
		storage.clearAssignment(record.contextKey, record.assignmentRevision ?? null);
		expect((await hook("hook-one", first.path, "resume")).hookSpecificOutput.additionalContext).toBe("");
		expect((await sql`SELECT count(*)::int AS count FROM agent_auth`)[0].count - before[0].count).toBe(2);
		expect(await sql`SELECT count(*)::int AS count FROM chat`).toEqual(beforeChats);
		expect(
			harness.storageRequestLogs().filter((line) => !beforeS2.includes(line) && /\/streams|\/records/.test(line)),
		).toEqual([]);

		for (const native of [first, second])
			expect(native.requests.some(({ method }) => method === "turn/start")).toBe(false);
		await harness.step("directory sharing", () => exerciseDirectorySharing(harness));
		await harness.step("session delivery", () => exerciseSessionDelivery(harness));
		await harness.step("discovery scheduling", () => exerciseDiscoveryScheduling(harness));
	} finally {
		for (const key of ["codex:hook-one", "codex:hook-two"]) {
			const reference = storage.getNativeAttachment(key)?.connection;

			try {
				if (reference) await closeRegistration(readRegistration(reference.registration));
			} catch {
				/* Invalidated connectors have already closed. */
			}
		}

		first.close();
		second.close();
		await harness.alice.run(["logout"]);
	}
}
