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

import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { type AgentOwnershipRow, resolveAgentOwner } from "@server/features/agents/agent-ownership";
import { isOrgAdmin } from "@server/features/auth/authorization";
import { logger } from "@server/infra/logger";
import { Autumn } from "autumn-js";
import { and, count, eq } from "drizzle-orm";

export const BILLING_FEATURES = {
	agents: "agents",
	organization: "organization",
	webhooks: "webhooks",
} as const;

let cachedClient: Autumn | null = null;

export class BillingReconciliationUnavailableError extends Error {
	constructor() {
		super("Autumn billing is not configured");
		this.name = "BillingReconciliationUnavailableError";
	}
}

/**
 * Lazily construct the Autumn client. Returns null when billing is unconfigured
 * (no AUTUMN_SECRET_KEY) so dev/self-host runs without billing and every gate
 * fails open.
 */
function getAutumn(): Autumn | null {
	const secretKey = process.env.AUTUMN_SECRET_KEY;
	if (!secretKey) {
		return null;
	}
	if (cachedClient) {
		return cachedClient;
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

export type AgentBillingOwner = { type: "user"; userId: string } | { type: "organization"; organizationId: string };

type AgentQuotaDatabase = Pick<typeof db, "select">;

/**
 * Serialize quota admission on the owner row and include every committed,
 * not-yet-reconciled agent in the provider balance check. Call inside the same
 * transaction that creates the agent so concurrent requests cannot share one slot.
 */
export async function lockAndCheckAgentCreationQuota(
	owner: AgentBillingOwner,
	database: AgentQuotaDatabase,
): Promise<boolean> {
	const customerId = owner.type === "user" ? owner.userId : owner.organizationId;
	const ownerTable = owner.type === "user" ? schema.user : schema.organization;
	const [lockedOwner] = await database
		.select({ id: ownerTable.id })
		.from(ownerTable)
		.where(eq(ownerTable.id, customerId))
		.for("update");
	if (!lockedOwner) return false;

	const ownershipCondition =
		owner.type === "user"
			? and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.agentOwnership.ownerUserId, owner.userId))
			: and(
					eq(schema.agentOwnership.ownerType, "organization"),
					eq(schema.agentOwnership.ownerOrgId, owner.organizationId),
				);
	const [owned] = await database.select({ value: count() }).from(schema.agentOwnership).where(ownershipCondition);
	return canAddAgent(customerId, Number(owned?.value ?? 0));
}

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
	return isOrgAdmin(membership.role);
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
export async function canAddAgent(customerId: string, currentOwnedAgentCount: number): Promise<boolean> {
	const autumn = getAutumn();
	if (!autumn) {
		return true;
	}
	try {
		// Ensure the customer exists before checking. Orgs created before billing
		// was enabled have no Autumn customer; without this the check would 404,
		// get caught below, and fail open — silently bypassing Free-plan limits.
		const customer = await autumn.customers.getOrCreate({ customerId });
		const rawObservedUsage = Number(customer.balances?.[BILLING_FEATURES.agents]?.usage ?? 0);
		const observedUsage = Number.isFinite(rawObservedUsage) ? Math.max(0, rawObservedUsage) : 0;
		const committedUsage = Number.isFinite(currentOwnedAgentCount) ? Math.max(0, currentOwnedAgentCount) : 0;
		const requiredBalance = Math.max(0, committedUsage - observedUsage + 1);
		const result = await autumn.check({
			customerId,
			featureId: BILLING_FEATURES.agents,
			requiredBalance,
		});
		return result.allowed ?? true;
	} catch (error) {
		logger.warn("billing: agent check failed, allowing (fail-open)", {
			customerId,
			error: errorMessage(error),
		});
		return true;
	}
}

/** Read the provider's absolute usage for durable reconciliation. */
export async function getAgentBillingUsage(customerId: string): Promise<number> {
	const autumn = getAutumn();
	if (!autumn) {
		throw new BillingReconciliationUnavailableError();
	}
	const customer = await autumn.customers.getOrCreate({ customerId });
	return Number(customer.balances?.[BILLING_FEATURES.agents]?.usage ?? 0);
}

/** Apply only the difference calculated by the durable external-sync worker. */
export async function trackAgentBillingDifference(
	customerId: string,
	difference: number,
	options: { headers: { "Idempotency-Key": string } },
): Promise<void> {
	const autumn = getAutumn();
	if (!autumn) throw new BillingReconciliationUnavailableError();
	if (difference === 0) return;
	await autumn.track(
		{ customerId, featureId: BILLING_FEATURES.agents, value: difference },
		{ headers: options.headers },
	);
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

/** Autumn customer id for an owner scope: personal user id or organization id. */
export function ownerCustomerId(ownership: Pick<AgentOwnershipRow, "ownerOrgId" | "ownerType" | "ownerUserId">) {
	return ownership.ownerType === "user" ? ownership.ownerUserId : ownership.ownerOrgId;
}

export async function ownerCustomerIdForAgent(agentUserId: string) {
	const owner = await resolveAgentOwner(agentUserId);
	if (!owner) return null;
	return owner.type === "user" ? owner.userId : owner.organizationId;
}
