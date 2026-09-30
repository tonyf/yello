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
import { and, asc, count, eq, gt, isNotNull, lte, notExists } from "drizzle-orm";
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

type Subscription = typeof mcpEventSubscription.$inferSelect;

type Delivery = typeof mcpEventDelivery.$inferSelect;

async function authorizeDelivery(tx: DbTransaction, subscription: Subscription, job: Delivery) {
	const authority = await grantAuthority(tx, subscription.grantId, subscription.scopeCeiling);

	if (!authority || subscription.expiresAt <= new Date()) return null;

	try {
		await requireEvents(authority.principal, { database: tx, lock: true });
	} catch (error) {
		if (!(error instanceof HostedEventError)) throw error;

		return null;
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

	if (!source || !decision) return null;

	if (!(await currentSubscription(tx, authority.principal.auth.user.id, decision, true))) return null;
	// Native routing committed its classification/billing decision; this is only its advisory transport.

	return authority;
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
}

function denied(): never {
	throw new HostedEventError(-32001, "Current event authority is required", "event_authority_unavailable");
}

async function requireEvents(principal: HostedAgentPrincipal, legal: Parameters<typeof hasAcceptedTerms>[1] = {}) {
	if (
		!principal.allowEvents ||
		principal.auth.agent.kind !== "persistent" ||
		!principal.auth.agentSession.agent.capabilityGrants.some(
			(grant) => grant.capability === "events:subscribe" && grant.status === "active",
		)
	)
		denied();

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

	if (!grant) return null;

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

	return { principal, expiresAt };
}

/** Trusted source configuration; no endpoint or background worker is activated by importing this module. */
export function createHostedEvents(config: { encryptionKey: string; transport?: typeof requestPublicHttps }) {
	const secrets = createWebhookSecretStore(config.encryptionKey);
	const webhook = createHostedWebhookTransport(config.transport);

	async function rotation(id: string, incoming: string, existing: Subscription | undefined, now: Date) {
		if (!existing || existing.expiresAt <= now)
			return { previousSecret: null, previousSecretExpiresAt: null, startedAt: now };

		if ((await secrets.open(id, existing.secret)) !== incoming) {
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
				startedAt: existing.startedAt,
			};
		}

		return {
			previousSecret: existing.previousSecret,
			previousSecretExpiresAt: existing.previousSecretExpiresAt,
			startedAt: existing.startedAt,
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
			const now = new Date();

			const [cached] = await db
				.select({ verifiedUntil: mcpEventSubscription.verifiedUntil })
				.from(mcpEventSubscription)
				.where(
					and(
						eq(mcpEventSubscription.grantId, principal.grantId),
						eq(mcpEventSubscription.callbackUrl, input.delivery.url),
						gt(mcpEventSubscription.expiresAt, now),
						gt(mcpEventSubscription.verifiedUntil, now),
					),
				)
				.limit(1);

			if (!cached) await webhook.verify({ id, callbackUrl: input.delivery.url }, input.delivery.secret, signal);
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

				const [existing] = await tx
					.select()
					.from(mcpEventSubscription)
					.where(eq(mcpEventSubscription.id, id))
					.for("update");

				const scopeCeiling = existing
					? existing.scopeCeiling.filter((scope) => current.consentedScopes.includes(scope))
					: current.consentedScopes;

				const narrowed = await grantAuthority(tx, current.grantId, scopeCeiling);

				if (!narrowed) denied();
				await requireRule(narrowed.principal, input.arguments.subscription_id, { database: tx, lock: true });
				const createdAt = new Date();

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

				if ((!existing || existing.expiresAt <= createdAt) && total >= SUBSCRIPTION_LIMIT)
					throw new HostedEventError(-32000, "Webhook subscription limit reached", "subscription_limit");

				if (existing && existing.expiresAt <= createdAt)
					await tx.delete(mcpEventDelivery).where(eq(mcpEventDelivery.subscriptionId, id));

				const values = {
					id,
					grantId: current.grantId,
					ruleId: input.arguments.subscription_id,
					scopeCeiling,
					callbackUrl: input.delivery.url,
					secret: sealed,
					expiresAt,
					verifiedUntil: cached?.verifiedUntil ?? new Date(createdAt.getTime() + VERIFICATION_CACHE_MS),
					...(await rotation(id, input.delivery.secret, existing, createdAt)),
				};

				signal.throwIfAborted();
				await tx
					.insert(mcpEventSubscription)
					.values(values)
					.onConflictDoUpdate({ target: mcpEventSubscription.id, set: values });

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
				signal.throwIfAborted();
				await tx
					.delete(mcpEventSubscription)
					.where(and(eq(mcpEventSubscription.id, id), eq(mcpEventSubscription.grantId, principal.grantId)));

				return {};
			});
		},

		/** Reconcile bounded batches from the durable router journal, independently of Redis or process memory. */
		enqueue: async () => {
			const rows = await db
				.select({ subscription: mcpEventSubscription, delivery: eventDelivery })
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

			for (const { subscription, delivery } of rows) {
				const record = InboxRecord.parse(delivery.record);
				const id = hostedDeliveryId(subscription.id, delivery.id);

				const body = JSON.stringify({
					eventId: id,
					name: HOSTED_EVENT_NAME,
					timestamp: record.event.occurredAt ?? record.matchedAt,
					data: HostedEventData.parse({
						agent_id: delivery.agentId,
						subscription_id: delivery.subscriptionId,
						delivery_id: delivery.id,
					}),
					cursor: null,
				});

				await db
					.insert(mcpEventDelivery)
					.values({
						id,
						subscriptionId: subscription.id,
						deliveryId: delivery.id,
						body,
						nextAttemptAt: new Date(),
					})
					.onConflictDoNothing();
			}

			return rows.length;
		},

		deliverOne: async (signal: AbortSignal) => {
			signal.throwIfAborted();

			// Commit an attempt lease before sending: a process crash consumes the attempt and preserves its ID.
			const claimed = await db.transaction(async (tx) => {
				const now = new Date();

				const [job] = await tx
					.select()
					.from(mcpEventDelivery)
					.where(and(eq(mcpEventDelivery.status, "pending"), lte(mcpEventDelivery.nextAttemptAt, now)))
					.orderBy(asc(mcpEventDelivery.nextAttemptAt), asc(mcpEventDelivery.id))
					.limit(1)
					.for("update", { skipLocked: true });

				if (!job) return null;

				if (job.attempts >= MAX_ATTEMPTS) {
					await tx
						.update(mcpEventDelivery)
						.set({ status: "failed", completedAt: now })
						.where(eq(mcpEventDelivery.id, job.id));

					return null;
				}

				const [value] = await tx
					.update(mcpEventDelivery)
					.set({
						attempts: job.attempts + 1,
						leaseToken: crypto.randomUUID(),
						leaseExpiresAt: new Date(now.getTime() + ATTEMPT_LEASE_MS),
						nextAttemptAt: new Date(now.getTime() + ATTEMPT_LEASE_MS),
					})
					.where(eq(mcpEventDelivery.id, job.id))
					.returning();

				return value ?? null;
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
				if (!(await lockHostedGrantParents(tx, binding.subscription.grantId))) return;
				await tx
					.select({ id: mcpAgentGrant.id })
					.from(mcpAgentGrant)
					.where(eq(mcpAgentGrant.id, binding.subscription.grantId))
					.for("share");

				// Native unsubscribe locks this parent before cascading into the webhook child.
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
				const authority = await authorizeDelivery(tx, subscription, job);

				if (!authority) {
					await recordAttemptResult(tx, subscription, job, 403);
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

		prune: async () =>
			db.transaction(async (tx) => {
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
					.where(lte(mcpEventSubscription.expiresAt, new Date()))
					.limit(BATCH_SIZE)
					.for("update", { skipLocked: true });

				for (const row of expired) await tx.delete(mcpEventSubscription).where(eq(mcpEventSubscription.id, row.id));

				return expired.length;
			}),
	};
}
