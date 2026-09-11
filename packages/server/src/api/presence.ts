import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { canReadPresence, presenceUnavailable } from "@server/features/presence/access";
import { requirePresenceReadAccess } from "@server/features/presence/middleware";
import {
	createPresenceSession,
	deletePresenceSession,
	queryPresenceSnapshots,
	upsertPresenceSession,
} from "@server/features/presence/presence";
import { presenceEvents } from "@server/features/presence/stream";
import { logger, serializeError } from "@server/infra/logger";
import { rateLimit } from "@server/infra/rate-limit";
import {
	PresenceAgentIdsQuery,
	PresenceLeaseResponse,
	PresenceSessionBody,
	PresenceSessionParams,
	PresenceSnapshotsResponse,
} from "@server/schemas/presence";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";

const app = new Hono<{
	Variables: AuthenticatedAuthType;
}>()
	.use("*", requireAuth)

	.post(
		"/sessions",
		rateLimit({
			name: "presence-create",
			limit: 60,
			windowSeconds: 60,
		}),
		requireAgentCapability("presence:write", false),
		requireAgent,
		describeRoute({
			description: "Create a presence lease for the calling agent.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				201: {
					description: "Presence lease",
					content: {
						"application/json": {
							schema: resolver(PresenceLeaseResponse),
						},
					},
				},
			},
		}),
		validator("json", PresenceSessionBody),
		async (c) => {
			const agent = c.get("agent");
			const { state } = c.req.valid("json");

			try {
				return c.json(
					await createPresenceSession({
						agentId: agent.id,
						state,
					}),
					201,
				);
			} catch (error) {
				return c.json(presenceUnavailable(error), 503);
			}
		},
	)

	.put(
		"/sessions/:sessionId",
		rateLimit({
			name: "presence-renew",
			limit: 240,
			windowSeconds: 60,
		}),
		requireAgentCapability("presence:write", false),
		requireAgent,
		describeRoute({
			description: "Renew a presence lease. Renewing an expired session recreates it.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				204: {
					description: "Renewed",
				},
			},
		}),
		validator("param", PresenceSessionParams),
		validator("json", PresenceSessionBody),
		async (c) => {
			const agent = c.get("agent");
			const { sessionId } = c.req.valid("param");
			const { state } = c.req.valid("json");

			try {
				await upsertPresenceSession({
					sessionId,
					agentId: agent.id,
					state,
				});

				return c.body(null, 204);
			} catch (error) {
				return c.json(presenceUnavailable(error), 503);
			}
		},
	)

	.delete(
		"/sessions/:sessionId",
		rateLimit({
			name: "presence-delete",
			limit: 240,
			windowSeconds: 60,
		}),
		requireAgentCapability("presence:write", false),
		requireAgent,
		describeRoute({
			description: "Delete a presence lease.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				204: {
					description: "Deleted",
				},
			},
		}),
		validator("param", PresenceSessionParams),
		async (c) => {
			const agent = c.get("agent");
			const { sessionId } = c.req.valid("param");

			try {
				await deletePresenceSession({
					sessionId,
					agentId: agent.id,
				});

				return c.body(null, 204);
			} catch (error) {
				return c.json(presenceUnavailable(error), 503);
			}
		},
	)

	.get(
		"/snapshots",
		rateLimit({
			name: "presence-query",
			limit: 300,
			windowSeconds: 60,
		}),
		requireAgentCapability("presence:read"),
		describeRoute({
			description: "Read presence snapshots for one or more visible agents.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Presence snapshots",
					content: {
						"application/json": {
							schema: resolver(PresenceSnapshotsResponse),
						},
					},
				},
			},
		}),
		validator("query", PresenceAgentIdsQuery),
		requirePresenceReadAccess,
		async (c) => {
			const { agentIds } = c.req.valid("query");

			return c.json(await queryPresenceSnapshots({ agentIds }));
		},
	)

	.get(
		"/events",
		rateLimit({
			name: "presence-events",
			limit: 60,
			windowSeconds: 60,
		}),
		requireAgentCapability("presence:read"),
		describeRoute({
			description: "Stream visible presence snapshots as server-sent events.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Presence event stream",
					content: {
						"text/event-stream": {
							schema: {
								type: "string",
							},
						},
					},
				},
			},
		}),
		validator("query", PresenceAgentIdsQuery),
		requirePresenceReadAccess,
		async (c) => {
			const { agentIds } = c.req.valid("query");

			const headers = {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-cache, no-transform",
			};

			// Hono dispatches HEAD through GET and discards the body without canceling it.
			if (c.req.method === "HEAD") return c.body(null, 200, headers);
			const userId = c.get("user").id;
			const agentId = c.get("agent")?.id ?? null;
			const organizationId = c.get("activeOrganizationId");

			const response = streamSSE(c, async (stream) => {
				const lifetime = new AbortController();

				const abort = () => {
					lifetime.abort();
					stream.abort();
				};

				// Reconnect repeats authentication and capability checks within 90 seconds.
				const expiry = setTimeout(abort, 90_000);
				const requestSignal = c.req.raw.signal;
				stream.onAbort(abort);
				requestSignal.addEventListener("abort", abort, { once: true });

				if (requestSignal.aborted) abort();

				try {
					for await (const event of presenceEvents({
						agentIds,
						signal: lifetime.signal,
						authorized: () => canReadPresence(userId, agentId, agentIds, organizationId),
					})) {
						if (lifetime.signal.aborted) break;
						const stalled = setTimeout(abort, 15_000);

						try {
							if (event.event === "keepalive") await stream.write(": keepalive\n\n");
							else await stream.writeSSE({ event: event.event, data: JSON.stringify(event.data) });
						} finally {
							clearTimeout(stalled);
						}
					}
				} catch (error) {
					if (!lifetime.signal.aborted) logger.warn("presence stream failed", serializeError(error));
				} finally {
					lifetime.abort();
					clearTimeout(expiry);
					requestSignal.removeEventListener("abort", abort);
				}
			});

			for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

			return response;
		},
	);

export default app;
