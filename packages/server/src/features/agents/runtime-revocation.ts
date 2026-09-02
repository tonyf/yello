import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, inArray, ne } from "drizzle-orm";
import { retireProfiles } from "./agent-profile-lifecycle";

/**
 * Revoke runtimes on the server's own authority.
 *
 * Agent Auth's revoke endpoint lets an agent revoke only itself, a host revoke
 * only its own runtimes, and a user session revoke the runtimes it owns. A swarm
 * orchestrator acts with an agent credential, so ending a swarm cannot go
 * through that endpoint. This applies the same row changes the endpoint makes
 * and then runs the profile lifecycle the endpoint would have emitted.
 */
export async function revokeAgentRuntimes(agentAuthIds: string[]): Promise<void> {
	const ids = [...new Set(agentAuthIds)];
	if (ids.length === 0) return;
	const now = new Date();

	await db.transaction(async (tx) => {
		await tx
			.update(schema.agentAuth)
			.set({ status: "revoked", publicKey: "", kid: null, updatedAt: now })
			.where(and(inArray(schema.agentAuth.id, ids), ne(schema.agentAuth.status, "revoked")));
		await tx
			.update(schema.agentCapabilityGrant)
			.set({ status: "revoked", updatedAt: now })
			.where(
				and(inArray(schema.agentCapabilityGrant.agentId, ids), ne(schema.agentCapabilityGrant.status, "revoked")),
			);
	});

	await retireProfiles(ids, true);
}
