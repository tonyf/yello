import { expect } from "bun:test";
import { AgentAuthClient } from "@auth/agent";
import { z } from "zod";
import type { FileAgentStorage } from "../../src/lib/agent-storage";
import type { CliE2EHarness } from "./harness";

/** Exercise the provider's actual collapsed summary and the server's current grant predicate. */
export async function exerciseEventAuthority(
	harness: CliE2EHarness,
	storage: FileAgentStorage,
	profileId: string,
	env: Record<string, string>,
) {
	const sql = harness.sql;
	const [binding] = await sql`SELECT agent_auth_id FROM agent_profile WHERE id=${profileId}`;
	const runtimeId = z.object({ agent_auth_id: z.string() }).parse(binding).agent_auth_id;
	const auth = new AgentAuthClient({ storage, urls: [harness.serverOrigin] });

	const [older] = await sql`
		SELECT id FROM agent_capability_grant WHERE agent_id=${runtimeId}
		AND capability='events:subscribe' AND status='active' AND constraints IS NULL
		AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC LIMIT 1`;

	const oldId = z.object({ id: z.string() }).parse(older).id;

	const [newer] = await sql`
		INSERT INTO agent_capability_grant (agent_id,capability,status,constraints,created_at,updated_at)
		SELECT agent_id,capability,'active','{"type":{"eq":"gmail"}}',created_at+interval '1 second',now()
		FROM agent_capability_grant WHERE id=${oldId} RETURNING id`;

	const newId = z.object({ id: z.string() }).parse(newer).id;

	try {
		const status = await auth.agentStatus(runtimeId);

		expect(status.agent_capability_grants.filter((grant) => grant.capability === "events:subscribe")).toEqual([
			expect.objectContaining({ status: "active", constraints: { type: { eq: "gmail" } } }),
		]);

		const subscribed = await harness.alice
			.spawn(["events", "subscribe", "--type", "gmail", "--key", "gmail-*"], { env })
			.waitForExit();

		expect(subscribed.exitCode, subscribed.stderr).toBe(0);
		expect(subscribed.stdout).not.toContain("approval_required");
		const before = await sql`SELECT count(*)::int AS count FROM approval_request WHERE agent_id=${runtimeId}`;
		await sql`UPDATE agent_capability_grant SET status='revoked' WHERE id=${oldId}`;

		const denied = await harness.alice
			.spawn(["events", "subscribe", "--type", "gmail", "--key", "denied-*"], { env })
			.waitForExit();

		expect(denied.exitCode).not.toBe(0);
		expect(JSON.parse(denied.stderr)).toMatchObject({
			error: { code: "event_authority_unavailable", status: 403 },
		});
		expect(await sql`SELECT count(*)::int AS count FROM approval_request WHERE agent_id=${runtimeId}`).toEqual(
			before,
		);
	} finally {
		await sql`UPDATE agent_capability_grant SET status='active' WHERE id=${oldId}`;
		await sql`DELETE FROM agent_capability_grant WHERE id=${newId}`;
		auth.destroy();
	}
}
