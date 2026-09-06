import { feature, item, plan } from "atmn";
import { BILLING_FEATURE_IDS, BILLING_PLANS } from "./protocol/billing";

export const agents = feature({
	id: BILLING_FEATURE_IDS.publicAgents,
	name: "Public agents",
	type: "metered",
	consumable: false,
});

export const organization = feature({
	id: BILLING_FEATURE_IDS.organization,
	name: "Organization creation",
	type: "boolean",
});

export const free = plan({
	id: BILLING_PLANS.free.id,
	name: BILLING_PLANS.free.name,
	autoEnable: true,
	items: [item({ featureId: agents.id, included: BILLING_PLANS.free.publicAgentLimit })],
});

export const standard = plan({
	id: BILLING_PLANS.standard.id,
	name: BILLING_PLANS.standard.name,
	price: { amount: BILLING_PLANS.standard.monthlyPrice, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true })],
});

export const org = plan({
	id: BILLING_PLANS.org.id,
	name: BILLING_PLANS.org.name,
	// Placeholder amount; final org pricing is TBD.
	price: { amount: BILLING_PLANS.org.monthlyPrice, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true }), item({ featureId: organization.id })],
});

export default {
	features: [agents, organization],
	plans: [free, standard, org],
};
