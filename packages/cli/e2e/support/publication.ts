import { expect } from "bun:test";
import { join } from "node:path";
import { AgentAuthClient } from "@auth/agent";
import { SQL } from "bun";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { YelloApi } from "../../src/lib/api";
import type { CliE2EHarness } from "./harness";
import type { AgentProfile } from "./types";

export async function exercisePublication(harness: CliE2EHarness, alice: AgentProfile) {
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));
	const auth = new AgentAuthClient({ storage, urls: [harness.serverOrigin] });
	const runtimeId = String(alice.agentAuthId);
	const api = new YelloApi(harness.serverOrigin, auth, runtimeId);
	const sql = new SQL(harness.databaseUrl);

	try {
		const [grant] =
			await sql`SELECT expires_at,created_at FROM agent_capability_grant WHERE agent_id=${runtimeId} AND capability='profile:publish' AND status='active' ORDER BY created_at DESC LIMIT 1`;

		expect(grant).toBeDefined();
		expect(new Date(grant.expires_at).getTime() - new Date(grant.created_at).getTime()).toBeGreaterThan(590000);
		expect(new Date(grant.expires_at).getTime() - new Date(grant.created_at).getTime()).toBeLessThanOrEqual(601000);
		expect(await api.unpublishSelf()).toMatchObject({ id: alice.id, visibility: "private" });
		// Existing publication authority is reusable until its ten-minute grant expires.
		const reused = await harness.alice.run(["agent", "visibility", "--visibility", "public"]);
		expect(reused.exitCode, `reuse: ${reused.stderr}`).toBe(0);
		expect(reused.stdout).not.toContain("approval_required");
		expect((await api.self()).visibility).toBe("public");
		await api.unpublishSelf();
		const updateToken = await auth.signJwt({ agentId: runtimeId, capabilities: ["profile:update"] });

		const rejected = await fetch(`${harness.serverOrigin}/api/agents/self/publication`, {
			method: "PUT",
			headers: { authorization: `Bearer ${updateToken.token}` },
		});

		expect(rejected.status).toBe(403);
		expect((await api.self()).visibility).toBe("private");
		await sql`UPDATE agent_capability_grant SET expires_at=now()-interval '1 second' WHERE agent_id=${runtimeId} AND capability='profile:publish'`;
		const publish = harness.alice.spawn(["agent", "visibility", "--visibility", "public"]);

		const event = (await publish.readJsonLine(
			(value) =>
				!!value &&
				typeof value === "object" &&
				"type" in value &&
				value.type === "agent.visibility.approval_required",
			30000,
		)) as { data: { userCode: string; verificationUriComplete: string } };

		const { userCode, verificationUriComplete } = event.data;
		expect(new URL(verificationUriComplete).pathname).toBe("/device/approve");
		expect(await harness.aliceHuman.previewAgentApproval(runtimeId, userCode)).toMatchObject({
			status: "active",
			capabilities: ["profile:publish"],
		});
		await expect(
			harness.bobHuman.approveCapabilities(runtimeId, userCode, ["profile:publish"]),
		).rejects.toMatchObject({ status: 403 });
		await expect(
			harness.aliceHuman.approveCapabilities(runtimeId, "WRONG-CODE", ["profile:publish"]),
		).rejects.toMatchObject({ status: 403 });
		expect((await api.self()).visibility).toBe("private");
		await harness.aliceHuman.approveCapabilities(runtimeId, userCode, ["profile:publish"]);
		const result = await publish.waitForExit();
		expect(result.exitCode, `renewal: ${result.stderr}`).toBe(0);
		expect((await api.self()).visibility).toBe("public");
	} finally {
		auth.destroy();
		await sql.close();
	}
}
