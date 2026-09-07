import { db } from "@server/db";
import { chat } from "@server/db/schema";
import { type AgentAuthType, requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { authorizeDelivery } from "@server/features/delivery/authorization";
import { DeliveryError } from "@server/features/delivery/errors";
import { describeSource, readSource } from "@server/features/delivery/source";
import { type ChatStore, useChatStore } from "@server/infra/s2";
import {
	DeliveryIdentity,
	DeliveryPollRequest,
	DeliveryPollResponse,
	DeliverySourcePage,
} from "@server/protocol/delivery";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute, resolver, validator } from "hono-openapi";
import { z } from "zod";

const app = new Hono<{ Variables: AgentAuthType & ChatStore }>()
	.use(
		"*",
		requireAuth,
		requireAgent,
		requireAgentCapability("chats:read", false),
		requireAgentCapability("chats:list", false),
	)
	.onError((error, c) => {
		if (error instanceof DeliveryError) return c.json({ error: error.code, message: error.message }, error.status);
		throw error;
	})
	.get(
		"/session",
		describeRoute({
			description: "Verify the existing runtime and capabilities before native delivery.",
			responses: {
				200: {
					description: "Current identity",
					content: { "application/json": { schema: resolver(DeliveryIdentity) } },
				},
			},
		}),
		async (c) => {
			const identityId = c.get("agent").id;
			const runtimeId = c.get("agentSession").agent.id;
			await authorizeDelivery(runtimeId, c.get("user").id, identityId);
			return c.json({ identityId, runtimeId });
		},
	)
	.get(
		"/sources",
		useChatStore,
		describeRoute({
			description: "Discover all chat sources for this runtime's identity, with independent receiver checkpoints.",
			responses: {
				200: {
					description: "Source page",
					content: { "application/json": { schema: resolver(DeliverySourcePage) } },
				},
			},
		}),
		validator("query", z.object({ after: z.uuid().optional() })),
		async (c) => {
			const identityId = c.get("agent").id;
			const runtimeId = c.get("agentSession").agent.id;
			const check = () => authorizeDelivery(runtimeId, c.get("user").id, identityId);
			await check();
			const { after } = c.req.valid("query");
			const rows = await db
				.select({ id: chat.id })
				.from(chat)
				.where(
					and(
						or(eq(chat.agentAId, identityId), eq(chat.agentBId, identityId)),
						after ? gt(chat.id, after) : undefined,
					),
				)
				.orderBy(chat.id)
				.limit(25);
			const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15_000)]);
			const sources = [];
			// Bound upstream concurrency as well as the response size.
			for (let i = 0; i < Math.min(rows.length, 24); i += 4)
				sources.push(
					...(await Promise.all(
						rows.slice(i, Math.min(i + 4, 24)).map((row) => describeSource(c.get("basin"), row.id, signal)),
					)),
				);
			await check();
			return c.json({ identityId, runtimeId, sources, next: rows.length > 24 ? (rows[23]?.id ?? null) : null });
		},
	)
	.post(
		"/poll",
		useChatStore,
		bodyLimit({ maxSize: 16 * 1024 }),
		describeRoute({
			description: "Read bounded incoming message references without changing any receiver's checkpoint.",
			responses: {
				200: {
					description: "Source batches",
					content: { "application/json": { schema: resolver(DeliveryPollResponse) } },
				},
			},
		}),
		validator("json", DeliveryPollRequest),
		async (c) => {
			const { identityId, sources } = c.req.valid("json");
			const runtimeId = c.get("agentSession").agent.id;
			const check = () => authorizeDelivery(runtimeId, c.get("user").id, identityId);
			await check();
			const ids = [...new Set(sources.map((s) => s.chatId))];
			const rows = await db
				.select({ id: chat.id })
				.from(chat)
				.where(and(inArray(chat.id, ids), or(eq(chat.agentAId, identityId), eq(chat.agentBId, identityId))));
			if (rows.length !== sources.length)
				throw new DeliveryError("source_unauthorized", "Chat is unavailable or is not part of this identity", 403);
			const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15_000)]);
			const batches = await Promise.all(
				sources.map((source) => readSource(c.get("basin"), identityId, source, signal)),
			);
			await check();
			return c.json({ identityId, runtimeId, batches });
		},
	);

export default app;
