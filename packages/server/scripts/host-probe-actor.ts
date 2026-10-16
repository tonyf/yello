import { createHash } from "node:crypto";
import type { DbTransaction } from "@server/db";
import { agentAuth, agentHost, agentProfile, mcpManagedRuntime } from "@server/db/schema";
import { createManagedCloudAgent } from "@server/features/mcp/managed-agent";
import { and, eq, sql } from "drizzle-orm";

/** Only the guarded synthetic seed calls this. It grants no runtime capability. */
export async function ensureHostProbeActor(tx: DbTransaction, id: string, resource: string) {
	// The probe has no detector gateway. Seed its fixed, private actor so owner
	// consent can select it; capabilities are granted only by that OAuth consent.
	const authorizationKey = createHash("sha256")
		.update(JSON.stringify(["synthetic-host-probe", id, resource]))
		.digest("hex");

	await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${authorizationKey}, 0))`);

	const [prior] = await tx
		.select()
		.from(mcpManagedRuntime)
		.where(eq(mcpManagedRuntime.authorizationKey, authorizationKey));

	if (!prior) {
		// Revocation purges retained keys and the managed row, while preserving
		// the runtime. A remaining actor requires inspection, never replacement.
		const [existing] = await tx.select({ id: agentAuth.id }).from(agentAuth).where(eq(agentAuth.userId, id)).limit(1);

		if (existing) throw new Error("Synthetic probe actor changed; inspect before replacing it");

		return createManagedCloudAgent(tx, id, authorizationKey, "Yello Chat Routing Probe");
	} else {
		const [actor] = await tx
			.select({ profile: agentProfile, runtime: agentAuth, host: agentHost })
			.from(agentProfile)
			.innerJoin(agentAuth, eq(agentAuth.id, agentProfile.agentAuthId))
			.innerJoin(agentHost, eq(agentHost.id, agentAuth.hostId))
			.where(and(eq(agentProfile.id, prior.profileId), eq(agentAuth.id, prior.runtimeId)));

		if (
			!actor ||
			actor.profile.userId !== id ||
			actor.profile.kind !== "persistent" ||
			actor.profile.visibility !== "private" ||
			actor.runtime.userId !== id ||
			actor.runtime.mode !== "delegated" ||
			actor.runtime.status !== "active" ||
			actor.host.id !== prior.hostId ||
			actor.host.userId !== id ||
			actor.host.status !== "active"
		)
			throw new Error("Synthetic probe actor changed; inspect before replacing it");
	}

	return prior.profileId;
}
