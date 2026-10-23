/** Stable Autumn identifiers shared by the server, web, and pricing configuration. */
export const BILLING_FEATURE_IDS = {
	persistentAgents: "agents",
	organization: "organization",
	seats: "seats",
	outboundRules: "outbound_rules",
	unlimitedChatHistory: "unlimited_chat_history",
} as const;

export const BILLING_PLAN_IDS = {
	free: "free",
	standard: "standard",
	org: "org",
} as const;

/** Upgrade suggestions for the editor. Access itself comes from the Autumn feature entitlement. */
export const OUTBOUND_RULE_UPGRADE_PLAN_IDS = [BILLING_PLAN_IDS.standard, BILLING_PLAN_IDS.org] as const;

export const BILLING_PLANS = {
	free: { id: BILLING_PLAN_IDS.free, name: "Free", monthlyPrice: 0, persistentAgentLimit: null },
	standard: { id: BILLING_PLAN_IDS.standard, name: "Personal", monthlyPrice: 10, persistentAgentLimit: null },
	// Keep the existing provider ID so subscription references remain stable.
	org: { id: BILLING_PLAN_IDS.org, name: "Teams", monthlyPrice: 10, minimumSeats: 3, persistentAgentLimit: null },
} as const;
