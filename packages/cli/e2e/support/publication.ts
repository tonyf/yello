import { expect } from "bun:test";
import { join } from "node:path";
import { AgentAuthClient } from "@auth/agent";
import { SQL } from "bun";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { YelloApi } from "../../src/lib/api";
import type { CliE2EHarness } from "./harness";
import type { AgentProfile } from "./types";

export async function exercisePublication(harness: CliE2EHarness, alice: AgentProfile, bob: AgentProfile) {
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));
	const auth = new AgentAuthClient({ storage, urls: [harness.serverOrigin] });
	const api = new YelloApi(harness.serverOrigin, auth, String(alice.agentAuthId));
	const sql = new SQL(harness.databaseUrl);
	const start = async () => {
		const result = await api.startPublication();
		if (result.alreadyPublic) throw new Error("Expected a private profile");
		return result;
	};
	try {
		expect((await api.unpublishSelf()).changed).toBe(true);
		expect((await api.unpublishSelf()).changed).toBe(false);
		// Cached capability grants must not bypass fresh operation approval.
		await sql`INSERT INTO agent_capability_grant (id,agent_id,capability,granted_by,created_at,updated_at,status) VALUES (${crypto.randomUUID()},${alice.agentAuthId},'profile:publish',${alice.userId},now(),now(),'active')`;
		const pending = await start();
		await expect(
			harness.bobHuman.decidePublication(pending.requestId, pending.userCode, "approve"),
		).rejects.toMatchObject({ status: 404 });
		await expect(
			harness.aliceHuman.decidePublication(pending.requestId, "0000-0000-0000-0000", "approve"),
		).rejects.toMatchObject({ status: 404 });
		await expect(api.publishSelf(pending.requestId)).rejects.toMatchObject({ code: "publication_approval_required" });
		await harness.aliceHuman.decidePublication(pending.requestId, pending.userCode, "deny");
		expect((await api.publicationStatus(pending.requestId)).status).toBe("denied");
		await expect(api.publishSelf(pending.requestId)).rejects.toMatchObject({ code: "publication_approval_required" });

		const approved = await start();
		await harness.aliceHuman.decidePublication(approved.requestId, approved.userCode, "approve");
		expect((await api.self()).visibility).toBe("private");
		// A different signed agent cannot consume the approved operation.
		const bobStorage = new FileAgentStorage(join(harness.bob.configDirectory, "agent-auth-v2", "state.json"));
		const bobAuth = new AgentAuthClient({ storage: bobStorage, urls: [harness.serverOrigin] });
		const bobApi = new YelloApi(harness.serverOrigin, bobAuth, String(bob.agentAuthId));
		try {
			await expect(bobApi.publicationStatus(approved.requestId)).rejects.toMatchObject({ status: 404 });
		} finally {
			bobAuth.destroy();
		}
		const published = await api.publishSelf(approved.requestId);
		expect(published).toMatchObject({ changed: true, profile: { id: alice.id, visibility: "public" } });
		expect(published.publicUrl).toContain(`/u/${harness.fixtures.alice.username}/${alice.username}`);
		expect(await api.publishSelf(approved.requestId)).toMatchObject({ changed: false });
		expect(await api.startPublication()).toMatchObject({ alreadyPublic: true });
		await api.unpublishSelf();
		await expect(api.publishSelf(approved.requestId)).rejects.toMatchObject({ code: "publication_target_changed" });

		const expired = await start();
		await harness.aliceHuman.decidePublication(expired.requestId, expired.userCode, "approve");
		await sql`UPDATE agent_publication_request SET expires_at=now()-interval '1 second' WHERE id=${expired.requestId}`;
		await expect(api.publishSelf(expired.requestId)).rejects.toMatchObject({ code: "publication_approval_expired" });
		expect((await api.self()).visibility).toBe("private");

		const changed = await start();
		await harness.aliceHuman.decidePublication(changed.requestId, changed.userCode, "approve");
		await api.updateSelf({ description: "Changed after publication approval" });
		await expect(api.publishSelf(changed.requestId)).rejects.toMatchObject({ code: "publication_target_changed" });

		const final = await start();
		await harness.aliceHuman.decidePublication(final.requestId, final.userCode, "approve");
		const attempts = await Promise.all([api.publishSelf(final.requestId), api.publishSelf(final.requestId)]);
		expect(attempts.filter((result) => result.changed)).toHaveLength(1);
		expect((await api.self()).visibility).toBe("public");
	} finally {
		auth.destroy();
		await sql.close();
	}
}
