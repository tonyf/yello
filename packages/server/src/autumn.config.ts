/**
 * Autumn pricing configuration. Published to Autumn with `bun run billing`
 * (`atmn push`) after `AUTUMN_SECRET_KEY` is set; this file is the source of
 * truth for plans/features and is read by the atmn CLI, not at server runtime.
 *
 * Model: Free / Standard / Org tiers —
 *   - Personal customers use `user.id`: Free grants 1 agent; Standard grants
 *     unlimited agents plus webhooks.
 *   - Org customers use `organization.id`: Org marks a paid organization and
 *     grants org-owned agents, members/teams, and webhooks.
 *
 * Prices and limits are placeholders — tune the amounts here (or in the Autumn
 * dashboard) and re-push.
 */
import { feature, item, plan } from "atmn";

export const agents = feature({
	id: "agents",
	name: "Agents",
	type: "metered",
	// Non-consumable: tracks the number of live agents (incremented on create,
	// decremented on delete) rather than accumulating spend.
	consumable: false,
});

export const webhooks = feature({
	id: "webhooks",
	name: "Webhook endpoints",
	type: "boolean",
});

export const organization = feature({
	id: "organization",
	name: "Organization",
	type: "boolean",
});

export const free = plan({
	id: "free",
	name: "Free",
	// Automatically attached when a personal customer is created.
	autoEnable: true,
	items: [
		// One agent, no webhooks.
		item({ featureId: agents.id, included: 1 }),
	],
});

export const standard = plan({
	id: "standard",
	name: "Standard",
	price: { amount: 1, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true }), item({ featureId: webhooks.id })],
});

export const org = plan({
	id: "org",
	name: "Org",
	// Placeholder amount; final org pricing is TBD.
	price: { amount: 99, interval: "month" },
	items: [
		item({ featureId: agents.id, unlimited: true }),
		item({ featureId: webhooks.id }),
		item({ featureId: organization.id }),
	],
});

export default {
	features: [agents, webhooks, organization],
	plans: [free, standard, org],
};
