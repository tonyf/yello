/**
 * Billing via Autumn (https://useautumn.com), a layer over Stripe.
 *
 * Autumn owns the Stripe customer/subscription/webhook lifecycle on its hosted
 * side; we only call the SDK (`check`/`track`) to gate countable resources and
 * read a summary for the dashboard. Autumn `customerId` is the personal
 * `user.id` for personal scope and `organization.id` for real organization
 * scope.
 *
 * Three features are defined in `src/autumn.config.ts`:
 *   - `agents`       — metered balance, +1 on agent create / -1 on delete.
 *   - `webhooks`     — boolean entitlement (off on Free).
 *   - `organization` — boolean entitlement for real org functionality.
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
	organization: "organization",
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
 * Eagerly provision an Autumn customer, so the Free plan and entitlements exist
 * before the first billing call. Idempotent
 * (`getOrCreate`) and best-effort: a no-op when billing is disabled, and a
 * logged warning — never a throw — when Autumn errors, so account creation is
 * never blocked on billing.
 */
export async function ensureBillingCustomer(customerId: string, name?: string): Promise<void> {
	const autumn = getAutumn();
	if (!autumn) {
		return;
	}
	try {
		await autumn.customers.getOrCreate({ customerId, name: name ?? null });
	} catch (error) {
		logger.warn("billing: ensure customer failed", { customerId, error: errorMessage(error) });
	}
}

/**
 * Resolve the personal Autumn billing customer id for a human user.
 */
export async function resolveBillingCustomerId(userId: string): Promise<string> {
	return userId;
}

/** Org roles allowed to manage billing (checkout, change plan, open portal). */
const BILLING_MANAGER_ROLES = new Set(["owner", "admin"]);

/**
 * Whether `userId` may manage billing for `organizationId` — i.e. is an owner or
 * admin of that org. Better Auth stores a member's role(s) as a comma-separated
 * string, so we split before matching. Used to gate the Autumn Better Auth
 * plugin's checkout/portal endpoints (see `auth.ts`) so a non-admin collaborator
 * can't drive plan changes for the shared account, even bypassing the UI.
 */
export async function isOrgBillingManager(organizationId: string, userId: string): Promise<boolean> {
	const [membership] = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)))
		.limit(1);
	if (!membership) {
		return false;
	}
	return membership.role.split(",").some((role) => BILLING_MANAGER_ROLES.has(role.trim()));
}

/**
 * Whether `userId` is still a member of `organizationId`. Used by the read-only
 * summary route before returning an explicit organization billing scope.
 */
export async function isOrgMember(organizationId: string, userId: string): Promise<boolean> {
	const [membership] = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)))
		.limit(1);
	return !!membership;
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
		// Ensure the customer exists before checking. Orgs created before billing
		// was enabled have no Autumn customer; without this the check would 404,
		// get caught below, and fail open — silently bypassing Free-plan limits.
		await autumn.customers.getOrCreate({ customerId: organizationId });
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
		// Ensure the customer exists first (see canAddAgent) so a missing customer
		// doesn't fail open and hand out webhooks the Free plan shouldn't have.
		await autumn.customers.getOrCreate({ customerId: organizationId });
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

/**
 * Whether an organization has the Org plan feature enabled.
 * Fails open (returns true) when billing is disabled or Autumn errors.
 */
export async function hasOrganizationPlan(organizationId: string): Promise<boolean> {
	const autumn = getAutumn();
	if (!autumn) {
		return true;
	}
	try {
		// Ensure checkout-created or pre-billing organizations have a customer
		// before checking the boolean org entitlement.
		await autumn.customers.getOrCreate({ customerId: organizationId });
		const result = await autumn.check({
			customerId: organizationId,
			featureId: BILLING_FEATURES.organization,
		});
		return result.allowed ?? true;
	} catch (error) {
		logger.warn("billing: organization check failed, allowing (fail-open)", {
			organizationId,
			error: errorMessage(error),
		});
		return true;
	}
}

export type BillingSummary = {
	/** Whether billing is configured at all (false ⇒ everything is unlimited). */
	enabled: boolean;
	/**
	 * Whether the summary below reflects live Autumn state. False when billing is
	 * configured but the fetch failed (outage / transient error) — the dashboard
	 * should show "Billing unavailable" rather than a misleading Free/off summary,
	 * matching the enforcement gates that fail open during the same outage.
	 */
	available: boolean;
	/** The customer's active (non-add-on) plan. */
	plan: { id: string; name: string | null } | null;
	/** Live-agent allowance and usage from the `agents` balance. */
	agents: { used: number; granted: number; remaining: number; unlimited: boolean } | null;
	/** Whether the plan includes webhook endpoints. */
	webhooks: boolean;
};

/**
 * Read a billing summary (plan + agent allowance + webhook entitlement) for the
 * dashboard customer. Uses `getOrCreate` so a brand-new personal or org account
 * is provisioned with its free plan on first view. Returns a disabled summary
 * when billing is off.
 */
export async function getBillingSummary(customerId: string): Promise<BillingSummary> {
	const autumn = getAutumn();
	if (!autumn) {
		return { enabled: false, available: true, plan: null, agents: null, webhooks: true };
	}

	try {
		const customer = await autumn.customers.getOrCreate({ customerId });
		const subscription = customer.subscriptions.find((sub) => !sub.addOn) ?? customer.subscriptions[0] ?? null;
		const agentBalance = customer.balances?.[BILLING_FEATURES.agents];

		return {
			enabled: true,
			available: true,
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
		logger.warn("billing: summary fetch failed", { customerId, error: errorMessage(error) });
		// Configured but couldn't read live state — flag as unavailable rather than
		// reporting a misleading Free/webhooks-off summary.
		return { enabled: true, available: false, plan: null, agents: null, webhooks: false };
	}
}
