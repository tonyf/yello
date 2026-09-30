import { isDeepStrictEqual } from "node:util";
import { db, type DbTransaction } from "@server/db";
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
import { EventError } from "./inbox";

export type Publication = typeof eventPublication.$inferSelect;

export type PublishInput = { event: InboundEvent; subscriptionId?: string };

/** Compare the original rule/runtime binding and live authority, including after provider waits. */
export async function currentSubscription(
	tx: DbTransaction,
	ownerId: string,
	decision: EventRoutingDecision,
	lock = false,
) {
	if (!decision.runtimeId) return undefined;
	const now = new Date();

	const query = tx
		.select({ organizationId: agentProfile.organizationId })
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
				eq(agentAuth.id, decision.runtimeId),
				eq(agentAuth.userId, ownerId),
				eq(agentAuth.status, "active"),
				or(isNull(agentAuth.expiresAt), gt(agentAuth.expiresAt, now)),
				eq(agentHost.status, "active"),
				or(isNull(agentHost.userId), eq(agentHost.userId, ownerId)),
				or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
				eq(agentCapabilityGrant.capability, "events:subscribe"),
				eq(agentCapabilityGrant.status, "active"),
				or(isNull(agentCapabilityGrant.expiresAt), gt(agentCapabilityGrant.expiresAt, now)),
				// No argument evaluator exists for instructed event publishing; constrained authority stays denied.
				or(isNull(agentCapabilityGrant.constraints), eq(agentCapabilityGrant.constraints, "{}")),
			),
		)
		.limit(1);

	const [current] = await (lock ? query.for("share") : query);

	return current;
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
	const plainAgents = new Set<string>();

	const plain = matched.filter((candidate) => {
		if (candidate.instruction && !input.subscriptionId) return false;

		if (plainAgents.has(candidate.agentId)) return false;
		plainAgents.add(candidate.agentId);

		return true;
	});

	const instructed = matched.filter((candidate) => candidate.instruction && !plainAgents.has(candidate.agentId));

	return [...plain, ...instructed].map((candidate) => ({
		subscriptionId: candidate.id,
		agentId: candidate.agentId,
		runtimeId: candidate.agent.agentAuthId,
		type: candidate.type,
		key: candidate.key,
		instruction: candidate.instruction,
		outcome: input.subscriptionId || !candidate.instruction ? "matches" : "pending",
		blockedReason: null,
	}));
}

/** Commit input and candidates before model or S2 side effects. First admission defines the retry identity. */
export async function capturePublication(userId: string, input: PublishInput) {
	return db.transaction(async (tx) => {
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
					input: normalized,
					routing: await snapshotRouting(tx, userId, input),
				})
				.onConflictDoNothing();
		const [row] = await tx.select().from(eventPublication).where(identity).for("update");

		if (!row) throw new EventError("publication_changed");

		if (row.expiresAt <= new Date()) throw new EventError("event_identity_expired");

		if (!isDeepStrictEqual(row.input, normalized)) throw new EventError("event_identity_conflict");
		EventRoutingDecision.array().parse(row.routing);

		return row;
	});
}
