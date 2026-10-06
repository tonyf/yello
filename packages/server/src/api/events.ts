import { type AuthenticatedAuthType, requireAuth, requireHuman } from "@server/features/auth";
import { EventError } from "@server/features/events/inbox";
import { listSubscriptions, publishEvent, unsubscribe } from "@server/features/events/router";
import { rateLimit } from "@server/infra/rate-limit";
import { EventSubscription } from "@server/protocol/events";
import {
	OwnerSubscriptionQuery,
	PublishBody,
	PublishResponse,
	SubscriptionList,
	SubscriptionParams,
} from "@server/schemas/events";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

// Owner routes: a signed-in human or a user API key. Agents subscribe through /inbox.
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth, requireHuman)
	.onError((error, c) => {
		if (error instanceof EventError) return c.json({ error: error.code }, error.status);
		throw error;
	})

	.post(
		"/",
		describeRoute({
			description:
				"Publish an event to the owner's matching agents, using one stable delivery identity per agent. " +
				"For ten days, retries must keep the original event and target; changed content or targets conflict. " +
				"Uncertain appends may repeat the same delivery. Only undecided original instructions are retried; " +
				"their subscriptions are listed in `unevaluated`.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Routed", content: { "application/json": { schema: resolver(PublishResponse) } } },
			},
		}),
		rateLimit({ name: "event-publish", limit: 120, windowSeconds: 60 }),
		validator("json", PublishBody),
		async (c) => c.json(await publishEvent(c.get("user").id, c.req.valid("json"), c.req.raw.signal)),
	)

	.get(
		"/subscriptions",
		describeRoute({
			description: "List subscriptions across the owner's agents, optionally for one agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Subscriptions",
					content: { "application/json": { schema: resolver(SubscriptionList) } },
				},
			},
		}),
		validator("query", OwnerSubscriptionQuery),
		async (c) => c.json({ data: await listSubscriptions({ userId: c.get("user").id, ...c.req.valid("query") }) }),
	)

	.delete(
		"/subscriptions/:subscriptionId",
		describeRoute({
			description: "Remove a subscription from one of the owner's agents.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Removed",
					content: { "application/json": { schema: resolver(EventSubscription) } },
				},
			},
		}),
		validator("param", SubscriptionParams),
		async (c) => c.json(await unsubscribe(c.req.valid("param").subscriptionId, { userId: c.get("user").id })),
	);

export default app;
