import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability } from "@server/features/auth";
import {
	authorizedDiscoveryChats,
	listDiscoveryChats,
	listRecentDiscoveryChats,
} from "@server/features/chat-discovery/list";
import { resolveDiscoveryPeers } from "@server/features/chat-discovery/peers";
import { discoveryEvents } from "@server/features/chat-discovery/stream";
import { DirectionalError } from "@server/features/chat/directional-store";
import { advisorySSE } from "@server/infra/sse";
import { MAX_DISCOVERY_PAGE_SIZE } from "@server/protocol/chat-discovery";
import { Hono } from "hono";
import { validator } from "hono-openapi";
import { z } from "zod";

export const chatDiscovery = new Hono<{ Variables: AuthenticatedAuthType }>()
	.onError((error, c) => {
		if (error instanceof DirectionalError) return c.json({ error: error.code }, error.status);

		throw error;
	})
	.use("*", requireAgent, requireAgentCapability("chats:list", false))
	.get(
		"/",
		validator(
			"query",
			z.object({
				cursor: z.string().max(4096).optional(),
				limit: z.coerce.number().int().min(1).max(MAX_DISCOVERY_PAGE_SIZE).default(100),
			}),
		),
		async (c) => {
			const { cursor, limit } = c.req.valid("query");

			return c.json(await listDiscoveryChats(c.get("agent").id, limit, cursor));
		},
	)
	.get(
		"/recent",
		validator("query", z.object({ limit: z.coerce.number().int().min(1).max(100).default(100) })),
		async (c) => c.json(await listRecentDiscoveryChats(c.get("agent").id, c.req.valid("query").limit)),
	)
	.post(
		"/peers",
		requireAgentCapability("profile:read", false),
		validator("json", z.object({ peerProfileIds: z.array(z.uuid()).min(1).max(500) })),
		async (c) => {
			return c.json(
				await resolveDiscoveryPeers(c.get("agent").id, c.get("user").id, c.req.valid("json").peerProfileIds),
			);
		},
	)
	.get("/events", (c) =>
		advisorySSE(c, async function* (signal) {
			const profileId = c.get("agent").id;

			for await (const event of discoveryEvents(
				profileId,
				(ids) => authorizedDiscoveryChats(profileId, ids),
				signal,
			)) {
				yield { event: event.type, data: JSON.stringify(event) };
			}
		}),
	);
