import { db, type DbTransaction } from "@server/db";
import {
	agentAuth,
	agentCapabilityGrant,
	agentHost,
	eventDelivery,
	eventPublication,
	eventSubscription,
	mcpAgentGrant,
	mcpEventDelivery,
	mcpEventSubscription,
	session,
} from "@server/db/schema";
import { eventCapabilityCondition } from "@server/features/events/authority";
import { currentSubscription } from "@server/features/events/publication";
import { hasAcceptedTerms, legalScope } from "@server/features/legal";
import { InboxRecord } from "@server/protocol/events";
import { and, asc, count, eq, exists, gt, isNotNull, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
	createHostedWebhookTransport,
	createWebhookSecretStore,
	HOSTED_EVENT_NAME,
	HostedEventArguments,
	HostedEventData,
	HostedEventError,
	HostedEventSubscribe,
	HostedEventUnsubscribe,
	hostedDeliveryId,
	hostedSubscriptionId,
} from "./hosted-event-protocol";
import { lockHostedGrantParents, resolveHostedAgentPrincipal } from "./hosted-grants";
import type { HostedAgentPrincipal, RevalidateHostedPrincipal } from "./hosted-principal";
import { requestPublicHttps } from "./public-https";

const DEFAULT_LIFETIME_MS = 24 * 60 * 60 * 1000;

const VERIFICATION_CACHE_MS = 10 * 60 * 1000;

const SECRET_ROTATION_MS = 5 * 60 * 1000;

const SUBSCRIPTION_LIMIT = 20;

const MAX_ATTEMPTS = 6;

const ATTEMPT_LEASE_MS = 30_000;

const BATCH_SIZE = 100;

const earlierDelivery = alias(mcpEventDelivery, "earlier_cloud_delivery");

const activeSubscription = alias(mcpEventSubscription, "active_cloud_subscription");

type Subscription = typeof mcpEventSubscription.$inferSelect;

type Delivery = typeof mcpEventDelivery.$inferSelect;

type SubscriptionSnapshot = { subscription: Subscription; startedAt: string };

function refreshIncarnation(
	existing: Subscription | undefined,
	keys: Pick<Subscription, "previousSecret" | "previousSecretExpiresAt">,
	now: Date,
) {
	if (existing && existing.expiresAt > now)
		return { active: true, updateStartedAt: sql`${mcpEventSubscription.startedAt}`, ...keys };

	return { active: false, updateStartedAt: now, previousSecret: null, previousSecretExpiresAt: null };
}

function hasVerifiedCallback(subscription: Subscription | undefined, now = new Date()): subscription is Subscription {
	return !!subscription && subscription.expiresAt > now && subscription.verifiedUntil > now;
}

async function authorizeDelivery(tx: DbTransaction, subscription: Subscription, job: Delivery) {
	if (!subscription.ruleId || !job.deliveryId) return { authority: null, retire: true };
	const authority = await grantAuthority(tx, subscription.grantId, subscription.scopeCeiling);

	if (!authority || subscription.expiresAt <= new Date()) return { authority: null, retire: true };

	try {
		await requireEvents(authority.principal, { database: tx, lock: true });
	} catch (error) {
		if (!(error instanceof HostedEventError)) throw error;

		return { authority: null, retire: true };
	}

	const [source] = await tx
		.select({ delivery: eventDelivery, publication: eventPublication })
		.from(eventDelivery)
		.innerJoin(eventPublication, eq(eventPublication.id, eventDelivery.publicationId))
		.where(
			and(
				eq(eventDelivery.id, job.deliveryId),
				eq(eventDelivery.agentId, authority.principal.auth.agent.id),
				eq(eventDelivery.userId, authority.principal.auth.user.id),
				eq(eventDelivery.subscriptionId, subscription.ruleId),
				gt(eventPublication.expiresAt, new Date()),
			),
		);

	const decision = source?.publication.routing.find(
		(entry) =>
			entry.agentId === authority.principal.auth.agent.id &&
			entry.subscriptionId === subscription.ruleId &&
			entry.outcome === "matches",
	);

	if (!source || !decision) return { authority: null, retire: false };

	if (!(await currentSubscription(tx, authority.principal.auth.user.id, decision, true)))
		return { authority: null, retire: false };

	if (source.publication.expiresAt <= new Date()) return { authority: null, retire: false };
	// Native routing committed its classification/billing decision; this is only its advisory transport.

	return { authority: { ...authority, publicationExpiresAt: source.publication.expiresAt }, retire: false };
}

async function recordAttemptResult(
	tx: DbTransaction,
	subscription: Subscription,
	job: Delivery,
	status: number | null,
) {
	const now = new Date();
	const accepted = status !== null && status >= 200 && status < 300;

	const retry =
		!accepted &&
		job.attempts < MAX_ATTEMPTS &&
		(status === null || status === 408 || status === 429 || status >= 500);

	const state = accepted ? "delivered" : retry ? "pending" : "failed";

	await tx
		.update(mcpEventDelivery)
		.set({
			status: state,
			lastStatus: status,
			completedAt: retry ? null : now,
			leaseToken: null,
			leaseExpiresAt: null,
			nextAttemptAt: new Date(now.getTime() + Math.min(300_000, 5000 * 2 ** (job.attempts - 1))),
		})
		.where(eq(mcpEventDelivery.id, job.id));

	if (status === 410)
		await tx.update(mcpEventSubscription).set({ expiresAt: now }).where(eq(mcpEventSubscription.id, subscription.id));

	if (subscription.policyId && state === "failed")
		await tx.update(mcpEventSubscription).set({ pausedAt: now }).where(eq(mcpEventSubscription.id, subscription.id));
}

function denied(): never {
	throw new HostedEventError(-32001, "Current event authority is required", "event_authority_unavailable");
}

function requireEventScopes(principal: HostedAgentPrincipal) {
	if (
		!principal.allowEvents ||
		!principal.auth.agentSession.agent.capabilityGrants.some(
			(grant) => grant.capability === "events:subscribe" && grant.status === "active",
		)
	)
		denied();
}

async function requireEvents(principal: HostedAgentPrincipal, legal: Parameters<typeof hasAcceptedTerms>[1] = {}) {
	requireEventScopes(principal);

	if (principal.auth.agent.kind !== "persistent") denied();

	if (!(await hasAcceptedTerms(legalScope(principal.auth.user.id, principal.auth.agent.organizationId), legal)))
		denied();
}

async function requireRule(
	principal: HostedAgentPrincipal,
	id: string,
	legal: Parameters<typeof hasAcceptedTerms>[1] = {},
) {
	await requireEvents(principal, legal);
	const database = legal.database ?? db;

	const query = database
		.select()
		.from(eventSubscription)
		.where(and(eq(eventSubscription.id, id), eq(eventSubscription.agentId, principal.auth.agent.id)));

	const [rule] = await (legal.lock ? query.for("share") : query);

	if (!rule) denied();

	return rule;
}

/** Grant locks serialize refresh/revocation with a delivery; this never treats stored OAuth as a bearer. */
async function grantAuthority(tx: DbTransaction, grantId: string, scopes: readonly string[], exclusive = false) {
	if (!(await lockHostedGrantParents(tx, grantId))) return null;
	const query = tx.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, grantId));
	const [grant] = await query.for(exclusive ? "update" : "share");

	if (!grant?.runtimeId || !grant.profileId) return null;

	const principal = await resolveHostedAgentPrincipal(
		{
			sub: grant.userId,
			client_id: grant.clientId,
			sid: grant.sessionId,
			mcp_grant: grant.id,
			scope: scopes.join(" "),
		},
		grant.resource,
		{ database: tx, lock: true },
	);

	if (!principal) return null;

	const [lifetime] = await tx
		.select({
			sessionExpires: session.expiresAt,
			runtimeExpires: agentAuth.expiresAt,
			hostExpires: agentHost.expiresAt,
		})
		.from(session)
		.innerJoin(agentAuth, eq(agentAuth.id, grant.runtimeId))
		.innerJoin(agentHost, eq(agentHost.id, agentAuth.hostId))
		.where(eq(session.id, grant.sessionId));

	if (!lifetime) return null;

	const eventGrants = await tx
		.select({ expiresAt: agentCapabilityGrant.expiresAt })
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(grant.runtimeId));

	if (!eventGrants.length) return null;

	const eventExpiresAt = Math.max(...eventGrants.map((entry) => entry.expiresAt?.getTime() ?? Infinity));

	const expiresAt = new Date(
		Math.min(
			grant.expiresAt.getTime(),
			lifetime.sessionExpires.getTime(),
			lifetime.runtimeExpires?.getTime() ?? Infinity,
			lifetime.hostExpires?.getTime() ?? Infinity,
			eventExpiresAt,
		),
	);

	if (expiresAt <= new Date()) return null;

	return { principal, expiresAt };
}

/** Reconciliation holds cascade parents and validates the selected subscription incarnation before enqueue. */
async function enqueueDelivery(
	subscription: Subscription,
	delivery: typeof eventDelivery.$inferSelect,
	startedAt: string,
) {
	if (!subscription.ruleId) return;
	const ruleId = subscription.ruleId;

	return db.transaction(async (tx) => {
		if (!(await lockHostedGrantParents(tx, subscription.grantId))) return;

		const [grant] = await tx
			.select()
			.from(mcpAgentGrant)
			.where(eq(mcpAgentGrant.id, subscription.grantId))
			.for("share");

		if (!grant?.profileId || !grant.runtimeId) return;

		const [publication] = await tx
			.select({ id: eventPublication.id })
			.from(eventPublication)
			.where(eq(eventPublication.id, delivery.publicationId))
			.for("share");

		if (!publication) return;

		const [native] = await tx
			.select({ id: eventDelivery.id })
			.from(eventDelivery)
			.where(eq(eventDelivery.id, delivery.id))
			.for("share");

		if (!native) return;

		const [rule] = await tx
			.select({ id: eventSubscription.id })
			.from(eventSubscription)
			.where(eq(eventSubscription.id, ruleId))
			.for("share");

		if (!rule) return;
		await tx
			.select({ id: mcpEventSubscription.id })
			.from(mcpEventSubscription)
			.where(eq(mcpEventSubscription.id, subscription.id))
			.for("share");

		// Compare SQL timestamps at their full precision; JS Date truncates PostgreSQL microseconds.
		const [current] = await tx
			.select({ subscription: mcpEventSubscription, delivery: eventDelivery })
			.from(mcpEventSubscription)
			.innerJoin(eventDelivery, eq(eventDelivery.id, delivery.id))
			.innerJoin(eventPublication, eq(eventPublication.id, eventDelivery.publicationId))
			.where(
				and(
					eq(mcpEventSubscription.id, subscription.id),
					eq(mcpEventSubscription.grantId, grant.id),
					eq(mcpEventSubscription.ruleId, ruleId),
					eq(mcpEventSubscription.startedAt, sql`${startedAt}::timestamptz`),
					gt(mcpEventSubscription.expiresAt, new Date()),
					gt(eventPublication.expiresAt, new Date()),
					eq(eventDelivery.agentId, grant.profileId),
					eq(eventDelivery.userId, grant.userId),
					eq(eventDelivery.subscriptionId, mcpEventSubscription.ruleId),
					isNotNull(eventDelivery.position),
					gt(eventDelivery.createdAt, mcpEventSubscription.startedAt),
				),
			)
			.limit(1);

		if (!current) return;
		const record = InboxRecord.parse(current.delivery.record);
		const id = hostedDeliveryId(current.subscription.id, current.delivery.id);

		const body = JSON.stringify({
			eventId: id,
			name: HOSTED_EVENT_NAME,
			timestamp: record.event.occurredAt ?? record.matchedAt,
			data: HostedEventData.parse({
				agent_id: current.delivery.agentId,
				subscription_id: current.delivery.subscriptionId,
				delivery_id: current.delivery.id,
			}),
			cursor: null,
		});

		await tx
			.insert(mcpEventDelivery)
			.values({
				id,
				subscriptionId: current.subscription.id,
				deliveryId: current.delivery.id,
				body,
				nextAttemptAt: new Date(),
			})
			.onConflictDoNothing();
	});
}

/** Trusted source configuration; no endpoint or background worker is activated by importing this module. */
export function createHostedCallbackLifecycle(config: {
	encryptionKey: string;
	transport?: typeof requestPublicHttps;
}) {
	const secrets = createWebhookSecretStore(config.encryptionKey);
	const webhook = createHostedWebhookTransport(config.transport);

	async function cachedVerification(snapshot: SubscriptionSnapshot | undefined, incoming: string) {
		if (!snapshot || !hasVerifiedCallback(snapshot.subscription)) return undefined;
		const existing = snapshot.subscription;
		const matches = (await secrets.open(existing.id, existing.secret)) === incoming;

		return matches && hasVerifiedCallback(existing) ? snapshot : undefined;
	}

	async function needsVerification(
		cached: SubscriptionSnapshot | undefined,
		existing: SubscriptionSnapshot | undefined,
		incoming: string,
		verifiedUntil: Date,
	) {
		if (verifiedUntil <= new Date()) return true;

		if (!cached) return false;

		if (!existing || existing.startedAt !== cached.startedAt) return true;

		return !(await cachedVerification(existing, incoming));
	}

	async function rotation(id: string, incoming: string, existing: Subscription | undefined, now: Date) {
		if (!existing || existing.expiresAt <= now) return { previousSecret: null, previousSecretExpiresAt: null };

		const previous = await secrets.open(id, existing.secret);

		if (existing.expiresAt <= new Date()) return { previousSecret: null, previousSecretExpiresAt: null };

		if (previous !== incoming) {
			if (
				existing.previousSecret &&
				existing.previousSecretExpiresAt &&
				existing.previousSecretExpiresAt > new Date()
			)
				throw new HostedEventError(
					-32602,
					"Previous callback key rotation is still active",
					"key_rotation_in_progress",
				);

			return {
				previousSecret: existing.secret,
				previousSecretExpiresAt: new Date(now.getTime() + SECRET_ROTATION_MS),
			};
		}

		return {
			previousSecret: existing.previousSecret,
			previousSecretExpiresAt: existing.previousSecretExpiresAt,
		};
	}

	async function signingKeys(subscription: Subscription) {
		const keys = [await secrets.open(subscription.id, subscription.secret)];

		if (
			subscription.previousSecret &&
			subscription.previousSecretExpiresAt &&
			subscription.previousSecretExpiresAt > new Date()
		) {
			const previous = await secrets.open(subscription.id, subscription.previousSecret);

			if (subscription.previousSecretExpiresAt > new Date()) keys.push(previous);
		}

		return keys;
	}

	return { secrets, webhook, rotation, cachedVerification, needsVerification, signingKeys };
}

export type HostedMessageSource = {
	enqueue(): Promise<number>;
	prune?(): Promise<number>;
	lockParents(tx: DbTransaction, subscription: Subscription): Promise<boolean>;
	authorize(
		tx: DbTransaction,
		subscription: Subscription,
		job: Delivery,
	): Promise<{ authority: { expiresAt: Date; publicationExpiresAt: Date } | null; retire: boolean }>;
};

async function authorizeHostedJob(
	tx: DbTransaction,
	subscription: Subscription,
	job: Delivery,
	messages?: HostedMessageSource,
) {
	if (subscription.policyId)
		return (await messages?.authorize(tx, subscription, job)) ?? { authority: null, retire: true };

	return authorizeDelivery(tx, subscription, job);
}

export function createHostedEvents(config: {
	encryptionKey: string;
	transport?: typeof requestPublicHttps;
	messages?: HostedMessageSource;
}) {
	const { secrets, webhook, rotation, cachedVerification, needsVerification, signingKeys } =
		createHostedCallbackLifecycle(config);

	return {
		list: async (principal: HostedAgentPrincipal) => {
			try {
				await requireEvents(principal);
			} catch (error) {
				if (error instanceof HostedEventError) return { events: [] };
				throw error;
			}

			return {
				events: [
					{
						name: HOSTED_EVENT_NAME,
						description:
							"A new owner-routed event is available for this agent's existing subscription. Use read_event with the delivery_id to retrieve the record. Webhook receipt does not acknowledge the native inbox.",
						delivery: ["webhook"],
						inputSchema: z.json().parse(z.toJSONSchema(HostedEventArguments)),
						payloadSchema: z.json().parse(z.toJSONSchema(HostedEventData)),
					},
				],
			};
		},

		subscribe: async (
			principal: HostedAgentPrincipal,
			raw: z.infer<typeof HostedEventSubscribe>,
			revalidate: RevalidateHostedPrincipal,
			signal: AbortSignal,
		) => {
			const input = HostedEventSubscribe.parse(raw);
			await requireRule(principal, input.arguments.subscription_id);
			signal.throwIfAborted();
			const id = hostedSubscriptionId(principal.grantId, principal.resource, input);

			const [previous] = await db
				.select({
					subscription: mcpEventSubscription,
					startedAt: sql<string>`${mcpEventSubscription.startedAt}::text`,
				})
				.from(mcpEventSubscription)
				.where(eq(mcpEventSubscription.id, id));

			// Reject overlapping key rotations before sending a challenge, then recheck under the row lock.
			await rotation(id, input.delivery.secret, previous?.subscription, new Date());
			const cached = await cachedVerification(previous, input.delivery.secret);
			let verifiedUntil = cached?.subscription.verifiedUntil ?? new Date();

			if (!cached) {
				await webhook.verify({ id, callbackUrl: input.delivery.url }, input.delivery.secret, signal);
				verifiedUntil = new Date(Date.now() + VERIFICATION_CACHE_MS);
			}

			const sealed = await secrets.seal(id, input.delivery.secret);
			const current = await revalidate();

			if (
				!current ||
				current.grantId !== principal.grantId ||
				current.auth.agent.id !== principal.auth.agent.id ||
				current.auth.agentSession.agent.id !== principal.auth.agentSession.agent.id
			)
				denied();

			return db.transaction(async (tx) => {
				const authority = await grantAuthority(tx, current.grantId, current.consentedScopes, true);

				if (!authority) denied();
				await requireRule(authority.principal, input.arguments.subscription_id, { database: tx, lock: true });

				const [snapshot] = await tx
					.select({
						subscription: mcpEventSubscription,
						startedAt: sql<string>`${mcpEventSubscription.startedAt}::text`,
					})
					.from(mcpEventSubscription)
					.where(eq(mcpEventSubscription.id, id))
					.for("update");

				const existing = snapshot?.subscription;
				const rotated = await rotation(id, input.delivery.secret, existing, new Date());

				if (await needsVerification(cached, snapshot, input.delivery.secret, verifiedUntil)) {
					await webhook.verify({ id, callbackUrl: input.delivery.url }, input.delivery.secret, signal);
					verifiedUntil = new Date(Date.now() + VERIFICATION_CACHE_MS);
				}

				const scopeCeiling = existing
					? existing.scopeCeiling.filter((scope) => current.consentedScopes.includes(scope))
					: current.consentedScopes;

				const narrowed = await grantAuthority(tx, current.grantId, scopeCeiling);

				if (!narrowed) denied();
				await requireRule(narrowed.principal, input.arguments.subscription_id, { database: tx, lock: true });
				const createdAt = new Date();
				const incarnation = refreshIncarnation(existing, rotated, createdAt);

				const expiresAt = new Date(
					Math.min(
						createdAt.getTime() + Math.min(input.ttlMs ?? DEFAULT_LIFETIME_MS, DEFAULT_LIFETIME_MS),
						narrowed.expiresAt.getTime(),
					),
				);

				if (expiresAt <= createdAt) denied();

				const [{ total = 0 } = {}] = await tx
					.select({ total: count() })
					.from(mcpEventSubscription)
					.where(
						and(eq(mcpEventSubscription.grantId, current.grantId), gt(mcpEventSubscription.expiresAt, createdAt)),
					);

				if (!incarnation.active && total >= SUBSCRIPTION_LIMIT)
					throw new HostedEventError(-32000, "Webhook subscription limit reached", "subscription_limit");

				if (existing && !incarnation.active)
					await tx.delete(mcpEventDelivery).where(eq(mcpEventDelivery.subscriptionId, id));

				const values = {
					id,
					grantId: current.grantId,
					ruleId: input.arguments.subscription_id,
					scopeCeiling,
					callbackUrl: input.delivery.url,
					secret: sealed,
					expiresAt,
					verifiedUntil,
					startedAt: createdAt,
					previousSecret: incarnation.previousSecret,
					previousSecretExpiresAt: incarnation.previousSecretExpiresAt,
				};

				if (expiresAt <= new Date()) denied();
				signal.throwIfAborted();
				await tx
					.insert(mcpEventSubscription)
					.values(values)
					.onConflictDoUpdate({
						target: mcpEventSubscription.id,
						set: { ...values, startedAt: incarnation.updateStartedAt },
					});

				if (expiresAt <= new Date()) denied();

				return { id, refreshBefore: expiresAt.toISOString(), cursor: null, truncated: false };
			});
		},

		unsubscribe: async (
			principal: HostedAgentPrincipal,
			raw: z.infer<typeof HostedEventUnsubscribe>,
			signal: AbortSignal,
		) => {
			const input = HostedEventUnsubscribe.parse(raw);
			const id = hostedSubscriptionId(principal.grantId, principal.resource, input);

			return db.transaction(async (tx) => {
				const authority = await grantAuthority(tx, principal.grantId, principal.consentedScopes, true);

				if (!authority) denied();
				requireEventScopes(authority.principal);
				signal.throwIfAborted();
				await tx
					.delete(mcpEventSubscription)
					.where(and(eq(mcpEventSubscription.id, id), eq(mcpEventSubscription.grantId, principal.grantId)));

				if (authority.expiresAt <= new Date()) denied();

				return {};
			});
		},

		/** Reconcile bounded batches from the durable router journal, independently of Redis or process memory. */
		enqueue: async () => {
			const messageCount = (await config.messages?.enqueue()) ?? 0;

			const rows = await db
				.select({
					subscription: mcpEventSubscription,
					delivery: eventDelivery,
					startedAt: sql<string>`${mcpEventSubscription.startedAt}::text`,
				})
				.from(mcpEventSubscription)
				.innerJoin(eventDelivery, eq(eventDelivery.subscriptionId, mcpEventSubscription.ruleId))
				.innerJoin(eventPublication, eq(eventPublication.id, eventDelivery.publicationId))
				.where(
					and(
						gt(mcpEventSubscription.expiresAt, new Date()),
						gt(eventPublication.expiresAt, new Date()),
						isNotNull(eventDelivery.position),
						gt(eventDelivery.createdAt, mcpEventSubscription.startedAt),
						notExists(
							db
								.select({ id: mcpEventDelivery.id })
								.from(mcpEventDelivery)
								.where(
									and(
										eq(mcpEventDelivery.subscriptionId, mcpEventSubscription.id),
										eq(mcpEventDelivery.deliveryId, eventDelivery.id),
									),
								),
						),
					),
				)
				.orderBy(asc(eventDelivery.createdAt), asc(eventDelivery.id), asc(mcpEventSubscription.id))
				.limit(BATCH_SIZE);

			for (const { subscription, delivery, startedAt } of rows)
				await enqueueDelivery(subscription, delivery, startedAt);

			return rows.length + messageCount;
		},

		deliverOne: async (signal: AbortSignal) => {
			signal.throwIfAborted();

			// Commit an attempt lease before sending: a process crash consumes the attempt and preserves its ID.
			const claimed = await db.transaction(async (tx) => {
				const now = new Date();

				const [job] = await tx
					.select()
					.from(mcpEventDelivery)
					.where(
						and(
							eq(mcpEventDelivery.status, "pending"),
							lte(mcpEventDelivery.nextAttemptAt, now),
							or(
								isNull(mcpEventDelivery.unitId),
								and(
									notExists(
										tx
											.select({ id: earlierDelivery.id })
											.from(earlierDelivery)
											.where(
												and(
													eq(earlierDelivery.subscriptionId, mcpEventDelivery.subscriptionId),
													lt(earlierDelivery.journalPosition, mcpEventDelivery.journalPosition),
													sql`${earlierDelivery.status} not in ('delivered','retired')`,
												),
											),
									),
									exists(
										tx
											.select({ id: activeSubscription.id })
											.from(activeSubscription)
											.where(
												and(
													eq(activeSubscription.id, mcpEventDelivery.subscriptionId),
													isNull(activeSubscription.pausedAt),
												),
											),
									),
								),
							),
						),
					)
					.orderBy(asc(mcpEventDelivery.nextAttemptAt), asc(mcpEventDelivery.id))
					.limit(1)
					.for("update", { skipLocked: true });

				if (!job) return null;

				const exhausted = job.attempts >= MAX_ATTEMPTS;

				const [value] = await tx
					.update(mcpEventDelivery)
					.set({
						attempts: exhausted ? job.attempts : job.attempts + 1,
						leaseToken: crypto.randomUUID(),
						leaseExpiresAt: new Date(now.getTime() + ATTEMPT_LEASE_MS),
						nextAttemptAt: new Date(now.getTime() + ATTEMPT_LEASE_MS),
					})
					.where(eq(mcpEventDelivery.id, job.id))
					.returning();

				return value ? { ...value, exhausted } : null;
			});

			if (!claimed) return false;

			if (!claimed.leaseToken) throw new Error("Missing durable webhook attempt lease");
			const leaseToken = claimed.leaseToken;

			const [binding] = await db
				.select({ subscription: mcpEventSubscription })
				.from(mcpEventSubscription)
				.where(eq(mcpEventSubscription.id, claimed.subscriptionId));

			if (!binding) return true;
			await db.transaction(async (tx) => {
				// Match cascading owner/client/session/host/runtime/profile deletion before locking their child grant.
				if (binding.subscription.policyId) {
					if (!config.messages || !(await config.messages.lockParents(tx, binding.subscription))) return;
				} else if (!(await lockHostedGrantParents(tx, binding.subscription.grantId))) return;
				await tx
					.select({ id: mcpAgentGrant.id })
					.from(mcpAgentGrant)
					.where(eq(mcpAgentGrant.id, binding.subscription.grantId))
					.for("share");

				// Native unsubscribe locks this parent before cascading into the webhook child.
				if (binding.subscription.ruleId)
					await tx
						.select({ id: eventSubscription.id })
						.from(eventSubscription)
						.where(eq(eventSubscription.id, binding.subscription.ruleId))
						.for("share");

				const [subscription] = await tx
					.select()
					.from(mcpEventSubscription)
					.where(eq(mcpEventSubscription.id, claimed.subscriptionId))
					.for("update");

				const [job] = await tx
					.select()
					.from(mcpEventDelivery)
					.where(and(eq(mcpEventDelivery.id, claimed.id), eq(mcpEventDelivery.leaseToken, leaseToken)))
					.for("update");

				if (!subscription || !job || !job.leaseExpiresAt || job.leaseExpiresAt <= new Date()) return;

				if (claimed.exhausted) {
					// Final-attempt crash recovery uses the same parent locks and pause transition as dispatch.
					await recordAttemptResult(tx, subscription, job, null);

					return;
				}

				const authorization = await authorizeHostedJob(tx, subscription, job, config.messages);

				const { authority } = authorization;

				if (!authority) {
					await recordAttemptResult(tx, subscription, job, 403);

					if (authorization.retire)
						await tx
							.update(mcpEventSubscription)
							.set({ expiresAt: new Date() })
							.where(eq(mcpEventSubscription.id, subscription.id));

					return;
				}

				const keys = await signingKeys(subscription);

				const remaining = Math.min(
					5000,
					subscription.expiresAt.getTime() - Date.now(),
					authority.expiresAt.getTime() - Date.now(),
					authority.publicationExpiresAt.getTime() - Date.now(),
					job.leaseExpiresAt.getTime() - Date.now(),
				);

				if (remaining <= 0) {
					await recordAttemptResult(tx, subscription, job, 403);

					return;
				}

				let status: number | null = null;

				try {
					const response = await webhook.send(
						subscription,
						job.id,
						job.body,
						keys,
						AbortSignal.any([signal, AbortSignal.timeout(remaining)]),
					);

					status = response.status;
				} catch {
					// An uncertain network response retains the same event ID and body for its bounded retry.
				}

				await recordAttemptResult(tx, subscription, job, status);
			});

			return true;
		},

		prune: async () => {
			const cloudPruned = (await config.messages?.prune?.()) ?? 0;

			return db.transaction(async (tx) => {
				const retired = await tx
					.select({ id: mcpEventSubscription.id })
					.from(mcpEventSubscription)
					.where(lte(mcpEventSubscription.previousSecretExpiresAt, new Date()))
					.limit(BATCH_SIZE)
					.for("update", { skipLocked: true });

				for (const row of retired)
					await tx
						.update(mcpEventSubscription)
						.set({ previousSecret: null, previousSecretExpiresAt: null })
						.where(eq(mcpEventSubscription.id, row.id));

				const expired = await tx
					.select({ id: mcpEventSubscription.id })
					.from(mcpEventSubscription)
					.where(and(lte(mcpEventSubscription.expiresAt, new Date()), isNotNull(mcpEventSubscription.ruleId)))
					.limit(BATCH_SIZE)
					.for("update", { skipLocked: true });

				for (const row of expired) await tx.delete(mcpEventSubscription).where(eq(mcpEventSubscription.id, row.id));

				return expired.length + cloudPruned;
			});
		},
	};
}
