/** Stable Autumn identifiers shared by the server, web, and pricing configuration. */
export const BILLING_FEATURE_IDS = {
	publicAgents: "agents",
	organization: "organization",
	seats: "seats",
} as const;

export const BILLING_PLAN_IDS = {
	free: "free",
	standard: "standard",
	org: "org",
} as const;

/** Plan-level benefit shared by every pricing version, including existing subscribers. */
export const OUTBOUND_RULE_PLAN_IDS = [BILLING_PLAN_IDS.standard, BILLING_PLAN_IDS.org] as const;

export const BILLING_PLANS = {
	free: { id: BILLING_PLAN_IDS.free, name: "Free", monthlyPrice: 0, publicAgentLimit: 1 },
	standard: { id: BILLING_PLAN_IDS.standard, name: "Personal", monthlyPrice: 10, publicAgentLimit: null },
	// Keep the existing provider ID so subscription references remain stable.
	org: { id: BILLING_PLAN_IDS.org, name: "Teams", monthlyPrice: 10, minimumSeats: 3, publicAgentLimit: null },
} as const;
