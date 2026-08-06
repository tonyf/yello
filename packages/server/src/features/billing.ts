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

import { logger } from "@server/infra/logger";
import { Autumn } from "autumn-js";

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
