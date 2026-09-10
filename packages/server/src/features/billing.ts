import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { logger } from "@server/infra/logger";
import { BILLING_FEATURE_IDS } from "@server/protocol/billing";
import { Autumn, HTTPClient } from "autumn-js";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

export const autumn = new Autumn({
	secretKey: process.env.AUTUMN_SECRET_KEY,
	failOpen: false,
	timeoutMs: 5_000,
	retryConfig: { strategy: "none" },
	httpClient: new HTTPClient().addHook("response", (response) => {
		// Autumn can also fail open server-side with HTTP 202. It is not a fresh entitlement.
		if (response.status === 202) throw new Error("Autumn entitlement temporarily unavailable");
	}),
});

export type AgentBillingScope = { userId: string; organizationId: string | null };

export const billingCustomerId = (scope: AgentBillingScope) => scope.organizationId ?? scope.userId;

export const billingConfigured = () => Boolean(process.env.AUTUMN_SECRET_KEY);

export class PublicAgentQuotaError extends Error {
	constructor(
		public readonly status: 403 | 503,
		public readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** A stale active-organization session must not create profiles in another scope. */
export async function requireAgentScopeMembership(tx: DbTransaction, scope: AgentBillingScope) {
	if (!scope.organizationId) return;

	const [membership] = await tx
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.userId, scope.userId), eq(schema.member.organizationId, scope.organizationId)))
		.for("share");

	if (!membership)
		throw new PublicAgentQuotaError(403, "organization_not_found", "Choose an organization you belong to.");
}

export async function countPublicAgents(scope: AgentBillingScope, reader: DbTransaction | typeof db = db) {
	const [result] = await reader
		.select({ value: count() })
		.from(schema.agentProfile)
		.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
		.where(
			and(
				eq(schema.agentProfile.visibility, "public"),
				scope.organizationId
					? eq(schema.agentProfile.organizationId, scope.organizationId)
					: and(eq(schema.agentProfile.userId, scope.userId), isNull(schema.agentProfile.organizationId)),
				liveAgentProfileCondition(),
			),
		);

	return result?.value ?? 0;
}

async function publicAgentEntitlement(scope: AgentBillingScope) {
	if (!billingConfigured()) {
		if (process.env.NODE_ENV === "production") throw publicAgentBillingUnavailable();

		return { limit: null, unlimited: true, allowed: true, overdrawn: false };
	}

	const controller = new AbortController();
	let timeout: ReturnType<typeof setTimeout> | undefined;

	try {
		const customerId = billingCustomerId(scope);

		const result = await Promise.race([
			checkPublicAgentEntitlement(customerId, controller.signal),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => {
					controller.abort();
					reject(publicAgentBillingUnavailable());
				}, 5_000);
			}),
		]);

		if (result.customerId !== customerId || !z.boolean().safeParse(result.allowed).success)
			throw publicAgentBillingUnavailable();
		const balance = result.balance;

		if (!result.allowed && !balance) return { limit: 0, unlimited: false, allowed: false, overdrawn: false };

		if (
			!balance ||
			balance.featureId !== BILLING_FEATURE_IDS.publicAgents ||
			!z.boolean().safeParse(balance.unlimited).success ||
			(!balance.unlimited && (!Number.isFinite(balance.granted) || balance.granted < 0))
		)
			throw new Error("Missing public agent entitlement");

		return {
			limit: balance.unlimited ? null : balance.granted,
			unlimited: balance.unlimited,
			allowed: result.allowed,
			overdrawn: balance.remaining < 0,
		};
	} catch {
		throw publicAgentBillingUnavailable();
	} finally {
		clearTimeout(timeout);
	}
}

/** Call only for growth, inside the transaction that inserts/publishes the profile.
 * Counts do not lock other profile rows, preserving runtime-before-profile locking.
 */
export async function lockPublicAgentScope(tx: DbTransaction, scope: AgentBillingScope) {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${`public-agent-admission:${billingCustomerId(scope)}`}, 0))`,
	);
}

export async function requirePublicAgentCapacity(tx: DbTransaction, scope: AgentBillingScope) {
	await requireAgentScopeMembership(tx, scope);
	await lockPublicAgentScope(tx, scope);
	let entitlement = await publicAgentEntitlement(scope);
	const used = await countPublicAgents(scope, tx);

	// A previous over-limit plan or delayed removal may leave the provider ledger negative.
	// Repair only that ambiguity, then require a fresh affirmative policy decision.
	if (!entitlement.allowed && entitlement.overdrawn && (entitlement.unlimited || used < (entitlement.limit ?? 0))) {
		try {
			await writePublicAgentUsage(tx, scope);
		} catch {
			/* Best effort: never turn a sync error into access. */
		}

		entitlement = await publicAgentEntitlement(scope);
	}

	if (!entitlement.allowed || (!entitlement.unlimited && used >= (entitlement.limit ?? 0))) {
		throw new PublicAgentQuotaError(
			403,
			"public_agent_limit_reached",
			"Your plan's public agent limit has been reached. Make an agent private or upgrade your plan.",
		);
	}
}

export async function getPublicAgentBillingStatus(scope: AgentBillingScope) {
	await syncPublicAgentUsage(scope);
	const used = await countPublicAgents(scope);

	try {
		const entitlement = await publicAgentEntitlement(scope);

		return {
			configured: billingConfigured(),
			available: true,
			customerId: billingCustomerId(scope),
			publicAgents: {
				used,
				limit: entitlement.allowed ? entitlement.limit : 0,
				unlimited: entitlement.allowed && entitlement.unlimited,
			},
		};
	} catch (error) {
		if (!(error instanceof PublicAgentQuotaError)) throw error;

		return {
			configured: billingConfigured(),
			available: false,
			customerId: billingCustomerId(scope),
			publicAgents: { used, limit: null, unlimited: false },
		};
	}
}

/** Separate lock namespace: ordinary admission does not wait for usage synchronization.
 * Acquire it before recounting so concurrent server processes cannot send old snapshots.
 * Only call after the mutation transaction has committed.
 */
export async function syncPublicAgentUsage(scope: AgentBillingScope): Promise<void> {
	if (!billingConfigured()) return;

	try {
		await db.transaction((tx) => writePublicAgentUsage(tx, scope));
	} catch (error) {
		logger.warn("Public agent usage sync failed", { customerId: billingCustomerId(scope), error: String(error) });
	}
}

async function writePublicAgentUsage(tx: DbTransaction, scope: AgentBillingScope) {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${`public-agent-sync:${billingCustomerId(scope)}`}, 0))`,
	);
	const usage = await countPublicAgents(scope, tx);
	await autumn.balances.update({
		customerId: billingCustomerId(scope),
		featureId: BILLING_FEATURE_IDS.publicAgents,
		usage,
	});
}

function publicAgentBillingUnavailable() {
	return new PublicAgentQuotaError(
		503,
		"billing_unavailable",
		"Billing is temporarily unavailable. Try publishing again later.",
	);
}

async function checkPublicAgentEntitlement(customerId: string, signal: AbortSignal) {
	const options = { signal, timeoutMs: 5_000 };
	const customer = await autumn.customers.getOrCreate({ customerId }, options);
	signal.throwIfAborted();

	if (customer.id !== customerId) throw publicAgentBillingUnavailable();

	return autumn.check({ customerId, featureId: BILLING_FEATURE_IDS.publicAgents, requiredBalance: 0 }, options);
}
