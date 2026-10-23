import { feature, item, plan } from "atmn";
import { BILLING_FEATURE_IDS, BILLING_PLANS } from "./protocol/billing";

export const agents = feature({
	id: BILLING_FEATURE_IDS.persistentAgents,
	name: "Persistent agents",
	type: "metered",
	consumable: false,
});

export const organization = feature({
	id: BILLING_FEATURE_IDS.organization,
	name: "Organization creation",
	type: "boolean",
});

export const outboundRules = feature({
	id: BILLING_FEATURE_IDS.outboundRules,
	name: "Outbound message rules",
	type: "boolean",
});

export const unlimitedChatHistory = feature({
	id: BILLING_FEATURE_IDS.unlimitedChatHistory,
	name: "Unlimited chat history",
	type: "boolean",
});

export const seats = feature({
	id: BILLING_FEATURE_IDS.seats,
	name: "Seats",
	type: "metered",
	consumable: false,
});

export const free = plan({
	id: BILLING_PLANS.free.id,
	name: BILLING_PLANS.free.name,
	autoEnable: true,
	items: [item({ featureId: agents.id, unlimited: true })],
});

export const standard = plan({
	id: BILLING_PLANS.standard.id,
	name: BILLING_PLANS.standard.name,
	price: { amount: BILLING_PLANS.standard.monthlyPrice, interval: "month" },
	items: [
		item({ featureId: agents.id, unlimited: true }),
		item({ featureId: outboundRules.id }),
		item({ featureId: unlimitedChatHistory.id }),
	],
});

export const org = plan({
	id: BILLING_PLANS.org.id,
	name: BILLING_PLANS.org.name,
	// The base covers the minimum seats; prepaid pricing charges only for seats above it.
	price: { amount: BILLING_PLANS.org.monthlyPrice * BILLING_PLANS.org.minimumSeats, interval: "month" },
	items: [
		item({ featureId: agents.id, unlimited: true }),
		item({ featureId: organization.id }),
		item({ featureId: outboundRules.id }),
		item({ featureId: unlimitedChatHistory.id }),
		item({
			featureId: seats.id,
			included: BILLING_PLANS.org.minimumSeats,
			price: { amount: BILLING_PLANS.org.monthlyPrice, interval: "month", billingMethod: "prepaid" },
		}),
	],
});

export default {
	features: [agents, organization, outboundRules, unlimitedChatHistory, seats],
	plans: [free, standard, org],
};
