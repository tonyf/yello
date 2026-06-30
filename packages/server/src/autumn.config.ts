/**
 * Autumn pricing configuration. Published to Autumn with `bun run billing`
 * (`atmn push`) after `AUTUMN_SECRET_KEY` is set; this file is the source of
 * truth for plans/features and is read by the atmn CLI, not at server runtime.
 *
 * Model: Free / Pro / Team tiers gating two features —
 *   - `agents`   metered (non-consumable, like seats): live-agent count.
 *   - `webhooks` boolean entitlement: off on Free, on for Pro/Team.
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

export const free = plan({
	id: "free",
	name: "Free",
	// Automatically attached when a customer (org) is created.
	autoEnable: true,
	items: [
		// One agent, no webhooks.
		item({ featureId: agents.id, included: 1 }),
	],
});

export const pro = plan({
	id: "pro",
	name: "Pro",
	price: { amount: 20, interval: "month" },
	items: [item({ featureId: agents.id, included: 10 }), item({ featureId: webhooks.id })],
});

export const team = plan({
	id: "team",
	name: "Team",
	price: { amount: 99, interval: "month" },
	items: [item({ featureId: agents.id, unlimited: true }), item({ featureId: webhooks.id })],
});

export default {
	features: [agents, webhooks],
	plans: [free, pro, team],
};
