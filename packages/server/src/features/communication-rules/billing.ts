import { autumn, billingConfigured, billingCustomerId, type AgentBillingScope } from "@server/features/billing";
import { logger } from "@server/infra/logger";
import { BILLING_FEATURE_IDS, BILLING_PLAN_IDS, OUTBOUND_RULE_UPGRADE_PLAN_IDS } from "@server/protocol/billing";
import type { OutboundRuleAccess } from "@server/protocol/outbound-rules";

export const RULE_BILLING_TIMEOUT_MS = 5_000;

/** Autumn owns entitlement and subscription lifecycle decisions; use the sender's stored scope. */
export async function outboundRuleAccess(scope: AgentBillingScope): Promise<OutboundRuleAccess> {
	const requiredPlanIds = scope.organizationId ? [BILLING_PLAN_IDS.org] : [...OUTBOUND_RULE_UPGRADE_PLAN_IDS];
	const base = { organizationId: scope.organizationId, requiredPlanIds };

	if (!billingConfigured())
		return { ...base, status: process.env.NODE_ENV === "production" ? "billing_unavailable" : "included" };
	const customerId = billingCustomerId(scope);
	const featureId = BILLING_FEATURE_IDS.outboundRules;

	try {
		const options = { signal: AbortSignal.timeout(RULE_BILLING_TIMEOUT_MS) };
		// CLI-only owners may not have opened billing yet. Autumn requires an existing customer.
		const customer = await autumn.customers.getOrCreate({ customerId }, options);
		options.signal.throwIfAborted();

		if (customer.id !== customerId) throw new Error("Missing billing customer");
		const result = await autumn.check({ customerId, featureId }, options);

		// Reject synthetic fail-open responses as well as an unrelated entitlement.
		if (result.customerId !== customerId || (result.allowed && result.flag?.featureId !== featureId))
			throw new Error("Missing outbound rule entitlement");

		return { ...base, status: result.allowed ? "included" : "upgrade_required" };
	} catch {
		logger.warn("Outbound rule billing unavailable", { customerId });

		return { ...base, status: "billing_unavailable" };
	}
}

export class RuleBillingError extends Error {
	readonly code;
	readonly retryable;
	readonly status;

	constructor(readonly access: OutboundRuleAccess) {
		const unavailable = access.status === "billing_unavailable";

		const plan = access.organizationId
			? "The sender's organization needs a Teams subscription"
			: "The sender's owner needs a Personal or Teams subscription";

		super(
			unavailable
				? "Outbound rule billing could not be verified. Try again later."
				: `${plan} for outbound rules. Upgrade or disable the saved rules to send messages.`,
		);
		this.code = unavailable
			? ("outbound_rule_billing_unavailable" as const)
			: ("outbound_rule_plan_required" as const);
		this.status = unavailable ? (503 as const) : (403 as const);
		this.retryable = unavailable;
	}
}

export function requireOutboundRuleAccess(access: OutboundRuleAccess) {
	if (access.status !== "included") throw new RuleBillingError(access);
}
