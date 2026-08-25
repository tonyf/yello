import { feature, item, plan } from "atmn";

export const agents = feature({
	id: "agents",
	name: "Agents",
	type: "metered",
	consumable: false,
});

export const organization = feature({
	id: "organization",
	name: "Organization",
	type: "boolean",
});

export const free = plan({
	id: "free",
	name: "Free",
	autoEnable: true,
	items: [item({ featureId: agents.id, included: 1 })],
});

export const standard = plan({
	id: "standard",
	name: "Standard",
	price: { amount: 1, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true })],
});

export const org = plan({
	id: "org",
	name: "Org",
	// Placeholder amount; final org pricing is TBD.
	price: { amount: 99, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true }), item({ featureId: organization.id })],
});

export default {
	features: [agents, organization],
	plans: [free, standard, org],
};
