import { isDeepStrictEqual } from "node:util";
import { db, type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import {
	agentAuth,
	agentCapabilityGrant,
	agentHost,
	agentProfile,
	eventPublication,
	eventSubscription,
} from "@server/db/schema";
import { EventRoutingDecision, type InboundEvent, matchesKey } from "@server/protocol/events";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { eventCapabilityCondition, lockEventOwner } from "./authority";
import { EventError } from "./inbox";

export type Publication = typeof eventPublication.$inferSelect;

export type PublishInput = { event: InboundEvent; subscriptionId?: string };

/** A delegated publisher holds its live consent locks in each mutation transaction. */
export type EventPublicationScope = { assertCurrent: (tx: DbTransaction) => Promise<void> };

/** Lock FK parents before publication/delivery rows, matching account and owned-profile cascades. */
export async function lockPublicationAgent(
	tx: DbTransaction,
	ownerId: string,
	agentId: string,
	routing: EventRoutingDecision[],
) {
	await lockEventOwner(tx, ownerId);

	const runtimeIds = new Set(
		routing
			.filter((decision) => decision.agentId === agentId)
			.flatMap((decision) => (decision.runtimeId ? [decision.runtimeId] : [])),
	);

	for (const runtimeId of [...runtimeIds].sort())
		await tx.select({ id: agentAuth.id }).from(agentAuth).where(eq(agentAuth.id, runtimeId)).for("share");
	await tx
		.select({ id: agentProfile.id })
		.from(agentProfile)
		.where(and(eq(agentProfile.id, agentId), eq(agentProfile.userId, ownerId)))
		.for("share");
}

/** Compare the original rule/runtime binding and live authority, including after provider waits. */
export async function currentSubscription(
	tx: DbTransaction,
	ownerId: string,
	decision: EventRoutingDecision,
	lock = false,
) {
	const runtimeId = decision.runtimeId;

	if (!runtimeId) return undefined;

	const query = (now: Date, grantId?: string) =>
		tx
			.select({ organizationId: agentProfile.organizationId, grantId: agentCapabilityGrant.id })
			.from(eventSubscription)
			.innerJoin(agentProfile, eq(agentProfile.id, eventSubscription.agentId))
			.innerJoin(agentAuth, eq(agentAuth.id, agentProfile.agentAuthId))
			.innerJoin(agentHost, eq(agentHost.id, agentAuth.hostId))
			.innerJoin(agentCapabilityGrant, eq(agentCapabilityGrant.agentId, agentAuth.id))
			.where(
				and(
					eq(eventSubscription.id, decision.subscriptionId),
					eq(eventSubscription.type, decision.type),
					decision.key === null ? isNull(eventSubscription.key) : eq(eventSubscription.key, decision.key),
					decision.instruction === null
						? isNull(eventSubscription.instruction)
						: eq(eventSubscription.instruction, decision.instruction),
					eq(agentProfile.id, decision.agentId),
					eq(agentProfile.userId, ownerId),
					eq(agentProfile.kind, "persistent"),
					eq(agentAuth.id, runtimeId),
					eq(agentAuth.userId, ownerId),
					eq(agentAuth.status, "active"),
					or(isNull(agentAuth.expiresAt), gt(agentAuth.expiresAt, now)),
					eq(agentHost.status, "active"),
					or(isNull(agentHost.userId), eq(agentHost.userId, ownerId)),
					or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
					grantId ? eq(agentCapabilityGrant.id, grantId) : undefined,
					eventCapabilityCondition(runtimeId, now),
				),
			)
			.limit(1);

	if (!lock) return (await query(new Date()))[0];

	// Joined row marks can lock the rule before its runtime/profile, reversing management's
	// order and deadlocking unsubscribe or profile deletion. Acquire authority before the rule.
	const [runtime] = await tx.select().from(agentAuth).where(eq(agentAuth.id, runtimeId)).for("share");

	if (!runtime) return undefined;
	await tx
		.select({ id: agentProfile.id })
		.from(agentProfile)
		.where(eq(agentProfile.id, decision.agentId))
		.for("share");
	await tx.select({ id: agentHost.id }).from(agentHost).where(eq(agentHost.id, runtime.hostId)).for("share");

	const [grant] = await tx
		.select({ id: agentCapabilityGrant.id })
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(runtimeId))
		.limit(1)
		.for("share");

	if (!grant) return undefined;
	await tx
		.select({ id: eventSubscription.id })
		.from(eventSubscription)
		.where(eq(eventSubscription.id, decision.subscriptionId))
		.for("share");

	// A lock wait can cross an expiry or binding change. Validate the exact rule and grant
	// against a fresh deadline only after every authority row is locked.
	const [fresh] = await query(new Date(), grant.id);

	return fresh;
}

async function snapshotRouting(
	tx: DbTransaction,
	userId: string,
	input: PublishInput,
): Promise<EventRoutingDecision[]> {
	const candidates = await tx.query.eventSubscription.findMany({
		where: input.subscriptionId
			? { id: { eq: input.subscriptionId }, agent: { userId: { eq: userId } } }
			: { type: { eq: input.event.type }, agent: { userId: { eq: userId } } },
		with: { agent: true },
		orderBy: { createdAt: "asc", id: "asc" },
	});

	if (input.subscriptionId && !candidates.length) throw new EventError("subscription_not_found", 404);
	const matched = candidates.filter((candidate) => input.subscriptionId || matchesKey(candidate.key, input.event.key));
	const plain = matched.filter((candidate) => input.subscriptionId || !candidate.instruction);
	const instructed = input.subscriptionId ? [] : matched.filter((candidate) => candidate.instruction);

	return [...plain, ...instructed].map((candidate) => ({
		subscriptionId: candidate.id,
		agentId: candidate.agentId,
		runtimeId: candidate.agent.agentAuthId,
		type: candidate.type,
		key: candidate.key,
		instruction: candidate.instruction,
		outcome: input.subscriptionId || !candidate.instruction ? "matches" : "pending",
		blockedReason: null,
		evaluationAttempts: 0,
	}));
}

/** Commit input and candidates before model or S2 side effects. First admission defines the retry identity. */
export async function capturePublication(userId: string, input: PublishInput, scope?: EventPublicationScope) {
	return db.transaction(async (tx) => {
		await scope?.assertCurrent(tx);

		const identity = and(
			eq(eventPublication.userId, userId),
			eq(eventPublication.eventType, input.event.type),
			eq(eventPublication.eventId, input.event.id),
		);

		const normalized = { event: input.event, subscriptionId: input.subscriptionId ?? null };
		const [existing] = await tx.select().from(eventPublication).where(identity);

		if (!existing)
			await tx
				.insert(eventPublication)
				.values({
					userId,
					eventType: input.event.type,
					eventId: input.event.id,
					input: toJsonb(normalized),
					routing: toJsonb(await snapshotRouting(tx, userId, input)),
				})
				.onConflictDoNothing();
		const [row] = await tx.select().from(eventPublication).where(identity).for("update");

		if (!row) throw new EventError("publication_changed");

		if (row.expiresAt <= new Date()) throw new EventError("event_identity_expired");

		if (!isDeepStrictEqual(row.input, normalized)) throw new EventError("event_identity_conflict");

		return { ...row, routing: EventRoutingDecision.array().parse(row.routing) };
	});
}
