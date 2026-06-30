/**
 * Billing via Autumn (https://useautumn.com), a layer over Stripe.
 *
 * Autumn owns the Stripe customer/subscription/webhook lifecycle on its hosted
 * side; we only call the SDK (`check`/`track`) to gate countable resources and
 * read a summary for the dashboard. The billing customer is the **organization**
 * — in Yello every human account auto-creates exactly one org (slug = username),
 * so the account's org id is its Autumn `customerId`.
 *
 * Two features are defined in `src/autumn.config.ts`:
 *   - `agents`   — metered balance, +1 on agent create / -1 on delete.
 *   - `webhooks` — boolean entitlement (off on Free).
 *
 * Gates **fail open**: if billing is unconfigured (no AUTUMN_SECRET_KEY, e.g. in
 * dev/self-host) or Autumn is unreachable, we log and allow the action rather
 * than blocking core product flows on a billing outage.
 */
import { Autumn } from "autumn-js";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { logger } from "@/lib/logger";

export const BILLING_FEATURES = {
	agents: "agents",
	webhooks: "webhooks",
} as const;

let cachedClient: Autumn | null = null;

/**
 * Lazily construct the Autumn client. Returns null when billing is unconfigured
 * (no AUTUMN_SECRET_KEY) so dev/self-host runs without billing and every gate
 * fails open.
 */
function getAutumn(): Autumn | null {
	if (cachedClient) {
		return cachedClient;
	}
	const secretKey = process.env.AUTUMN_SECRET_KEY;
	if (!secretKey) {
		return null;
	}
	cachedClient = new Autumn({ secretKey });
	return cachedClient;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Whether billing enforcement is active (AUTUMN_SECRET_KEY is set). */
export function isBillingEnabled(): boolean {
	return !!process.env.AUTUMN_SECRET_KEY;
}

/**
 * Resolve the Autumn billing customer id for a human user: the org where they
 * are the `owner` (their account org). Mirrors the member→organization join used
 * by `users.ts:/me/organization`, but for the owning human rather than an agent.
 */
export async function resolveBillingCustomerId(userId: string): Promise<string | null> {
	const [membership] = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.role, "owner")))
		.limit(1);
	return membership?.organizationId ?? null;
}

/**
 * Whether the account can add one more agent under its current plan.
 * Fails open (returns true) when billing is disabled or Autumn errors.
 */
export async function canAddAgent(organizationId: string): Promise<boolean> {
	const autumn = getAutumn();
	if (!autumn) {
		return true;
	}
	try {
		const result = await autumn.check({
			customerId: organizationId,
			featureId: BILLING_FEATURES.agents,
			requiredBalance: 1,
		});
		return result.allowed ?? true;
	} catch (error) {
		logger.warn("billing: agent check failed, allowing (fail-open)", {
			organizationId,
			error: errorMessage(error),
		});
		return true;
	}
}

/**
 * Adjust the account's tracked `agents` usage by `delta` (+1 on create, -1 on
 * delete) so the Autumn balance stays in sync without a metering cron. Best
 * effort: a tracking failure is logged but never blocks the mutation.
 */
export async function trackAgentDelta(organizationId: string, delta: number): Promise<void> {
	const autumn = getAutumn();
	if (!autumn) {
		return;
	}
	try {
		await autumn.track({
			customerId: organizationId,
			featureId: BILLING_FEATURES.agents,
			value: delta,
		});
	} catch (error) {
		logger.warn("billing: agent track failed", { organizationId, delta, error: errorMessage(error) });
	}
}

/**
 * Whether the account's plan includes webhook endpoints.
 * Fails open (returns true) when billing is disabled or Autumn errors.
 */
export async function hasWebhooks(organizationId: string): Promise<boolean> {
	const autumn = getAutumn();
	if (!autumn) {
		return true;
	}
	try {
		const result = await autumn.check({
			customerId: organizationId,
			featureId: BILLING_FEATURES.webhooks,
		});
		return result.allowed ?? true;
	} catch (error) {
		logger.warn("billing: webhook check failed, allowing (fail-open)", {
			organizationId,
			error: errorMessage(error),
		});
		return true;
	}
}

export type BillingSummary = {
	/** Whether billing is configured at all (false ⇒ everything is unlimited). */
	enabled: boolean;
	/** The customer's active (non-add-on) plan. */
	plan: { id: string; name: string | null } | null;
	/** Live-agent allowance and usage from the `agents` balance. */
	agents: { used: number; granted: number; remaining: number; unlimited: boolean } | null;
	/** Whether the plan includes webhook endpoints. */
	webhooks: boolean;
};

/**
 * Read a billing summary (plan + agent allowance + webhook entitlement) for the
 * dashboard. Uses `getOrCreate` so a brand-new account is provisioned with its
 * free plan on first view. Returns a disabled summary when billing is off.
 */
export async function getBillingSummary(organizationId: string): Promise<BillingSummary> {
	const autumn = getAutumn();
	if (!autumn) {
		return { enabled: false, plan: null, agents: null, webhooks: true };
	}

	try {
		const customer = await autumn.customers.getOrCreate({ customerId: organizationId });
		const subscription = customer.subscriptions.find((sub) => !sub.addOn) ?? customer.subscriptions[0] ?? null;
		const agentBalance = customer.balances?.[BILLING_FEATURES.agents];

		return {
			enabled: true,
			plan: subscription ? { id: subscription.planId, name: subscription.plan?.name ?? null } : null,
			agents: agentBalance
				? {
						used: agentBalance.usage,
						granted: agentBalance.granted,
						remaining: agentBalance.remaining,
						unlimited: agentBalance.unlimited,
					}
				: null,
			webhooks: !!customer.flags?.[BILLING_FEATURES.webhooks],
		};
	} catch (error) {
		logger.warn("billing: summary fetch failed", { organizationId, error: errorMessage(error) });
		return { enabled: true, plan: null, agents: null, webhooks: false };
	}
}
