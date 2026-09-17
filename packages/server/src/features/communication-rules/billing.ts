import { autumn, billingConfigured, billingCustomerId, type AgentBillingScope } from "@server/features/billing";
import { logger } from "@server/infra/logger";
import { BILLING_PLAN_IDS, OUTBOUND_RULE_PLAN_IDS } from "@server/protocol/billing";
import type { OutboundRuleAccess } from "@server/protocol/outbound-rules";
import { z } from "zod";

export const RULE_BILLING_TIMEOUT_MS = 5_000;

const PaidCustomer = z.object({
	id: z.string(),
	subscriptions: z.array(
		z.object({
			planId: z.string(),
			status: z.string(),
			addOn: z.boolean(),
			pastDue: z.boolean(),
			expiresAt: z.number().finite().nullable(),
			scope: z.string().optional(),
		}),
	),
});

/** Use the sender's persisted scope, never the viewer's active workspace.
 * Plan identity deliberately covers older pricing versions without repricing customers.
 */
export async function outboundRuleAccess(scope: AgentBillingScope): Promise<OutboundRuleAccess> {
	const requiredPlanIds = scope.organizationId ? [BILLING_PLAN_IDS.org] : [...OUTBOUND_RULE_PLAN_IDS];
	const base = { organizationId: scope.organizationId, requiredPlanIds };

	if (!billingConfigured())
		return { ...base, status: process.env.NODE_ENV === "production" ? "billing_unavailable" : "included" };
	const customerId = billingCustomerId(scope);
	const controller = new AbortController();
	let timeout: ReturnType<typeof setTimeout> | undefined;

	try {
		const response = await Promise.race([
			autumn.customers.getOrCreate(
				{ customerId },
				{ signal: controller.signal, timeoutMs: RULE_BILLING_TIMEOUT_MS },
			),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => {
					controller.abort();
					reject(new Error("Outbound rule billing check timed out"));
				}, RULE_BILLING_TIMEOUT_MS);
			}),
		]);

		const customer = PaidCustomer.parse(response);

		if (customer.id !== customerId) throw new Error("Mismatched billing customer");

		const included = customer.subscriptions.some(
			(subscription) =>
				requiredPlanIds.some((id) => id === subscription.planId) &&
				subscription.status === "active" &&
				!subscription.addOn &&
				!subscription.pastDue &&
				(subscription.scope === undefined || subscription.scope === "customer") &&
				(subscription.expiresAt === null || subscription.expiresAt > Date.now()),
		);

		return { ...base, status: included ? "included" : "upgrade_required" };
	} catch {
		logger.warn("Outbound rule billing unavailable", { customerId });

		return { ...base, status: "billing_unavailable" };
	} finally {
		clearTimeout(timeout);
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
