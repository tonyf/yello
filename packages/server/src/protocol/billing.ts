/** Stable Autumn identifiers shared by the server, web, and pricing configuration. */
export const BILLING_FEATURE_IDS = {
	publicAgents: "agents",
	organization: "organization",
} as const;

export const BILLING_PLAN_IDS = {
	free: "free",
	standard: "standard",
	org: "org",
} as const;

export const BILLING_PLANS = {
	free: { id: BILLING_PLAN_IDS.free, name: "Free", monthlyPrice: 0, publicAgentLimit: 1 },
	standard: { id: BILLING_PLAN_IDS.standard, name: "Standard", monthlyPrice: 1, publicAgentLimit: null },
	org: { id: BILLING_PLAN_IDS.org, name: "Org", monthlyPrice: 99, publicAgentLimit: null },
} as const;
