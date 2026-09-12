import { expect, test } from "bun:test";
import type { CliStreamingProcess } from "./support/cli";
import { exerciseDirectorySharing } from "./support/directory-sharing";
import { CliE2EHarness } from "./support/harness";

const liveTest = process.env.YELLO_RUN_CLI_E2E === "1" ? test : test.skip;

type ApprovalEvent = { data: { userCode: string; verificationUriComplete: string } };

async function approval(command: CliStreamingProcess, type: string) {
	return (await command.readJsonLine(
		(value) => !!value && typeof value === "object" && "type" in value && value.type === type,
		30000,
	)) as ApprovalEvent;
}

liveTest(
	"visibility uses real agent capability approval without human CLI credentials",
	async () => {
		const harness = await CliE2EHarness.start();

		try {
			const login = harness.alice.spawn(["login", "--headless"]);
			const event = await approval(login, "login.approval_required");
			await harness.aliceHuman.approveDevice(event.data.userCode);
			expect((await login.waitForExit()).exitCode).toBe(0);

			const created = await harness.alice.run([
				"agent",
				"create",
				"--name",
				"Visibility",
				"--username",
				"visibility",
			]);

			expect(created.exitCode, created.stderr).toBe(0);
			const profile = (created.json as { data: { agent: { handle: string; id: string } } }).data.agent;
			const selected = await harness.alice.run(["agent", "use", profile.handle]);
			expect(selected.exitCode, selected.stderr).toBe(0);
			await exerciseDirectorySharing(harness);
			expect((await harness.alice.run(["logout"])).exitCode).toBe(0);
			const org = await harness.aliceHuman.createOrganization("Visibility", `visibility-${harness.runId}`);
			const inspected = await harness.alice.run(["agent", "visibility"]);
			expect(inspected.exitCode, inspected.stderr).toBe(0);
			expect((inspected.json as { data: { organizations: unknown[] } }).data.organizations).toContainEqual({
				id: org.id,
				name: org.name,
			});

			for (const [visibility, capabilities] of [
				["public", ["profile:publish"]],
				["organization", ["profile:share"]],
			] as const) {
				const command = harness.alice.spawn([
					"agent",
					"visibility",
					"--visibility",
					visibility,
					...(visibility === "organization" ? ["--organization", org.id] : []),
				]);

				const event = await approval(command, "agent.visibility.approval_required");
				const agentId = new URL(event.data.verificationUriComplete).searchParams.get("agent_id");

				if (!agentId) throw new Error("Missing approval agent ID");
				expect(await harness.aliceHuman.previewAgentApproval(agentId, event.data.userCode)).toMatchObject({
					capabilities: [...capabilities],
				});
				await expect(
					harness.bobHuman.approveCapabilities(agentId, event.data.userCode, [...capabilities]),
				).rejects.toMatchObject({ status: 403 });
				await harness.aliceHuman.approveCapabilities(agentId, event.data.userCode, [...capabilities]);
				const result = await command.waitForExit();
				expect(result.exitCode, result.stderr).toBe(0);
				expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!).data.agent).toMatchObject({
					id: profile.id,
					visibility,
				});
			}

			const privateResult = await harness.alice.run(["agent", "visibility", "--visibility", "private"]);
			expect(privateResult.exitCode, privateResult.stderr).toBe(0);
			expect(privateResult.stdout).not.toContain("approval_required");
			const reused = await harness.alice.run(["agent", "visibility", "--visibility", "public"]);
			expect(reused.exitCode, reused.stderr).toBe(0);
			expect(reused.stdout).not.toContain("approval_required");

			const rejected = await harness.alice.run([
				"agent",
				"visibility",
				"--visibility",
				"organization",
				"--organization",
				crypto.randomUUID(),
			]);

			expect(rejected.exitCode).toBe(1);
			expect(JSON.parse(rejected.stderr).error.code).toBe("invalid_organization");
		} finally {
			await harness.stop();
		}
	},
	300000,
);
