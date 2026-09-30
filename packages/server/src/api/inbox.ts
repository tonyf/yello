import { type AgentAuthType, requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { requireEventAuthority } from "@server/features/events/authority";
import {
	ackInbox,
	claimInbox,
	EventError,
	inboxState,
	openInbox,
	releaseInbox,
	renewInboxLease,
} from "@server/features/events/inbox";
import { readDeliveredEvent } from "@server/features/events/read";
import { listSubscriptions, subscribe, unsubscribe } from "@server/features/events/router";
import { InboxRecord, EventSubscription, InboxState } from "@server/protocol/events";
import {
	InboxAckBody,
	InboxClaim,
	InboxClaimBody,
	InboxProof,
	InboxStreamQuery,
	SubscribeBody,
	SubscriptionList,
	SubscriptionParams,
} from "@server/schemas/events";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";
import { z } from "zod";

// The calling agent's own event inbox and the subscriptions that fill it. API keys never reach these routes.
const app = new Hono<{ Variables: AgentAuthType }>()
	.use("*", requireAuth, requireAgent, requireAgentCapability("events:subscribe", false), requireEventAuthority)
	.onError((error, c) => {
		if (error instanceof EventError) return c.json({ error: error.code }, error.status);
		throw error;
	})

	.get(
		"/",
		describeRoute({
			description: "Inspect the inbox: its generation, tail, acknowledged position, and current owner.",
			responses: {
				200: { description: "Inbox", content: { "application/json": { schema: resolver(InboxState) } } },
			},
		}),
		async (c) => c.json(await inboxState(c.get("agent").id)),
	)

	.post(
		"/subscriptions",
		describeRoute({
			description:
				"Subscribe to events the owner publishes. Subscribing again with the same rule returns the existing subscription.",
			responses: {
				200: {
					description: "Subscription",
					content: { "application/json": { schema: resolver(EventSubscription) } },
				},
			},
		}),
		validator("json", SubscribeBody),
		async (c) => c.json(await subscribe(c.get("agent"), c.req.valid("json"))),
	)

	.get(
		"/subscriptions",
		describeRoute({
			description: "List this agent's subscriptions.",
			responses: {
				200: {
					description: "Subscriptions",
					content: { "application/json": { schema: resolver(SubscriptionList) } },
				},
			},
		}),
		async (c) => c.json({ data: await listSubscriptions({ agentId: c.get("agent").id }) }),
	)

	.get(
		"/events/:deliveryId",
		describeRoute({
			description: "Read one authorized event record without claiming or acknowledging its native inbox.",
			responses: {
				200: { description: "Event", content: { "application/json": { schema: resolver(InboxRecord) } } },
			},
		}),
		validator("param", z.strictObject({ deliveryId: z.uuid() })),
		async (c) =>
			c.json(
				await readDeliveredEvent(
					{
						user: c.get("user"),
						agent: c.get("agent"),
						agentSession: c.get("agentSession"),
						activeOrganizationId: null,
					},
					c.req.valid("param").deliveryId,
				),
			),
	)

	.delete(
		"/subscriptions/:subscriptionId",
		describeRoute({ description: "Remove one of this agent's subscriptions." }),
		validator("param", SubscriptionParams),
		async (c) => c.json(await unsubscribe(c.req.valid("param").subscriptionId, { agentId: c.get("agent").id })),
	)

	.post(
		"/owner",
		describeRoute({
			description:
				"Claim delivery ownership. Every claim rotates the fencing token, so the previous owner's acknowledgments fail.",
			responses: {
				200: { description: "Claimed", content: { "application/json": { schema: resolver(InboxClaim) } } },
			},
		}),
		validator("json", InboxClaimBody),
		async (c) => c.json(await claimInbox(c.get("agent").id, c.req.valid("json"))),
	)

	.post(
		"/owner/check",
		describeRoute({
			description:
				"Verify delivery ownership before presenting events. This is also the owner's heartbeat: it renews the claim's lease.",
		}),
		validator("json", InboxProof),
		async (c) => {
			await renewInboxLease(c.get("agent").id, c.req.valid("json"));

			return c.json({ active: true });
		},
	)

	.post(
		"/owner/release",
		describeRoute({ description: "Give up delivery ownership so another session can claim the inbox at once." }),
		validator("json", InboxProof),
		async (c) => c.json(await releaseInbox(c.get("agent").id, c.req.valid("json"))),
	)

	.post(
		"/ack",
		describeRoute({ description: "Advance the acknowledged position. Acknowledgments never move it backward." }),
		validator("json", InboxAckBody),
		async (c) => c.json(await ackInbox(c.get("agent").id, c.req.valid("json"))),
	)

	.get(
		"/stream",
		describeRoute({ description: "Follow one inbox generation from a position as server-sent `record` events." }),
		validator("query", InboxStreamQuery),
		async (c) => {
			// Bounded connections recheck authentication at reconnect and cancel stalled upstream reads.
			const connection = new AbortController();
			const signal = AbortSignal.any([c.req.raw.signal, connection.signal, AbortSignal.timeout(55_000)]);

			// Validation and the read session happen before responding, so their errors keep HTTP statuses.
			const entries = await openInbox(c.get("agent").id, c.req.valid("query"), signal).catch((error) => {
				connection.abort();
				throw error;
			});

			return streamSSE(c, async (stream) => {
				stream.onAbort(() => connection.abort());

				try {
					for await (const entry of entries)
						await stream.writeSSE({ event: "record", id: entry.position, data: JSON.stringify(entry) });
				} catch (error) {
					if (!signal.aborted)
						await stream.writeSSE({
							event: "error",
							data: JSON.stringify({ error: error instanceof EventError ? error.code : "stream_failed" }),
						});
				} finally {
					connection.abort();
				}
			});
		},
	);

export default app;
