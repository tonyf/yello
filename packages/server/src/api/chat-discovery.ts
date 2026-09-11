import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability } from "@server/features/auth";
import { authorizedDiscoveryChats, listDiscoveryChats } from "@server/features/chat-discovery/list";
import { resolveDiscoveryPeers } from "@server/features/chat-discovery/peers";
import { discoveryEvents } from "@server/features/chat-discovery/stream";
import { DirectionalError } from "@server/features/chat/directional-store";
import { logger, serializeError } from "@server/infra/logger";
import { Hono } from "hono";
import { validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";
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
				limit: z.coerce.number().int().min(1).max(500).default(100),
			}),
		),
		async (c) => {
			const { cursor, limit } = c.req.valid("query");

			return c.json(await listDiscoveryChats(c.get("agent").id, limit, cursor));
		},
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
	.get("/events", (c) => {
		const profileId = c.get("agent").id;

		const headers = {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache, no-transform",
		};

		// Hono dispatches HEAD through GET, then discards the body without canceling it.
		if (c.req.method === "HEAD") return c.body(null, 200, headers);

		const response = streamSSE(c, async (stream) => {
			const lifetime = new AbortController();

			const abort = () => {
				lifetime.abort();
				stream.abort();
			};

			const expiry = setTimeout(abort, 60_000);
			const requestSignal = c.req.raw.signal;
			stream.onAbort(abort);
			requestSignal.addEventListener("abort", abort, { once: true });

			if (requestSignal.aborted) abort();

			try {
				for await (const event of discoveryEvents(
					profileId,
					(ids) => authorizedDiscoveryChats(profileId, ids),
					lifetime.signal,
				)) {
					if (lifetime.signal.aborted) break;
					await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
				}
			} catch (error) {
				if (!lifetime.signal.aborted)
					logger.warn("chat discovery stream failed", { profileId, ...serializeError(error) });
			} finally {
				lifetime.abort();
				clearTimeout(expiry);
				requestSignal.removeEventListener("abort", abort);
			}
		});

		for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

		return response;
	});
