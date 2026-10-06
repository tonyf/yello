import { db } from "@server/db";
import type { DbTransaction } from "@server/db";
import { agentAuth, agentCapabilityGrant, agentHost, user } from "@server/db/schema";
import { lockOwnedAgent, OwnedAgentError } from "@server/features/agents/owned-agent-management";
import type { AgentAuthType } from "@server/features/auth/middleware";
import type { AgentProfile } from "@server/schemas/agents";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { EventError } from "./errors";

/** Event arguments have no constraint evaluator yet. Only current unrestricted grants authorize them. */
export function eventCapabilityCondition(runtimeId: string, now = new Date()) {
	return and(
		eq(agentCapabilityGrant.agentId, runtimeId),
		eq(agentCapabilityGrant.capability, "events:subscribe"),
		eq(agentCapabilityGrant.status, "active"),
		or(isNull(agentCapabilityGrant.expiresAt), gt(agentCapabilityGrant.expiresAt, now)),
		or(
			isNull(agentCapabilityGrant.constraints),
			eq(agentCapabilityGrant.constraints, "null"),
			eq(agentCapabilityGrant.constraints, "{}"),
		),
	);
}

/** Recheck database authority, including narrowing that occurred after session resolution. */
export const requireEventAuthority = createMiddleware<{ Variables: AgentAuthType }>(async (c, next) => {
	const [grant] = await db
		.select({ id: agentCapabilityGrant.id })
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(c.get("agentSession").agent.id))
		.limit(1);

	if (!grant) return c.json({ error: "event_authority_unavailable" }, 403);
	await next();
});

/** Use the management lock order, then validate the caller's binding against current authority. */
export async function lockEventAgent(tx: DbTransaction, caller: AgentProfile) {
	await lockEventOwner(tx, caller.userId);

	const locked = await lockOwnedAgent(tx, caller.id, caller.userId).catch((error) => {
		if (error instanceof OwnedAgentError) throw new EventError("event_authority_unavailable", 403);
		throw error;
	});

	const { profile, runtime } = locked;

	if (profile.kind !== "persistent") throw new EventError("persistent_agent_required", 403);

	if (!runtime || !caller.agentAuthId || profile.agentAuthId !== caller.agentAuthId)
		throw new EventError("event_authority_unavailable", 403);

	const [host] = await tx.select().from(agentHost).where(eq(agentHost.id, runtime.hostId)).for("share");

	const [grant] = await tx
		.select()
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(runtime.id))
		.limit(1)
		.for("share");

	// Locks hold status/binding stable, but deadlines continue advancing during billing/provisioning.
	const assertCurrent = async () => {
		if (!host || !grant) throw new EventError("event_authority_unavailable", 403);
		const now = new Date();

		const [current] = await tx
			.select({ id: agentAuth.id })
			.from(agentAuth)
			.innerJoin(agentHost, eq(agentHost.id, agentAuth.hostId))
			.innerJoin(agentCapabilityGrant, eq(agentCapabilityGrant.agentId, agentAuth.id))
			.where(
				and(
					eq(agentAuth.id, runtime.id),
					eq(agentAuth.status, "active"),
					or(isNull(agentAuth.expiresAt), gt(agentAuth.expiresAt, now)),
					eq(agentHost.status, "active"),
					or(isNull(agentHost.userId), eq(agentHost.userId, caller.userId)),
					or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
					eq(agentCapabilityGrant.id, grant.id),
					eventCapabilityCondition(runtime.id, now),
				),
			);

		if (!current) throw new EventError("event_authority_unavailable", 403);
	};

	await assertCurrent();

	return { profile, assertCurrent };
}

/** Account deletion takes the user first, then cascades through runtime/profile/event rows. */
export async function lockEventOwner(tx: DbTransaction, ownerId: string) {
	await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("key share");
}

/** Keep native event mutations under the current binding and recheck deadlines after every awaited effect. */
export async function withEventAgent<T>(caller: AgentProfile, operation: (tx: DbTransaction) => Promise<T>) {
	return db.transaction(async (tx) => {
		const { assertCurrent } = await lockEventAgent(tx, caller);
		const result = await operation(tx);
		await assertCurrent();

		return result;
	});
}
