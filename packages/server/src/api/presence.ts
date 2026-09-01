import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { presenceUnavailable } from "@server/features/presence/access";
import { requirePresenceReadAccess } from "@server/features/presence/middleware";
import {
	createPresenceSession,
	deletePresenceSession,
	queryPresenceSnapshots,
	upsertPresenceSession,
} from "@server/features/presence/presence";
import { createPresenceEventStream } from "@server/features/presence/stream";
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
		requireAgent,
		requireAgentCapability("presence:write", false),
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
			const agent = c.get("agent")!;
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
		requireAgent,
		requireAgentCapability("presence:write", false),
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
			const agent = c.get("agent")!;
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
		requireAgent,
		requireAgentCapability("presence:write", false),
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
			const agent = c.get("agent")!;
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

			return new Response(
				createPresenceEventStream({
					agentIds,
					signal: c.req.raw.signal,
				}),
				{
					headers: {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-cache, no-transform",
						connection: "keep-alive",
					},
				},
			);
		},
	);

export default app;
