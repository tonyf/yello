import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AgentAuthType, AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth } from "@server/features/auth";
import {
	createPresenceSession,
	deletePresenceSession,
	queryPresenceSnapshots,
	upsertPresenceSession,
} from "@server/features/presence/presence";
import { createPresenceEventStream, reservePresenceEventStream } from "@server/features/presence/stream";
import { logger, serializeError } from "@server/infra/logger";
import { rateLimit } from "@server/infra/rate-limit";
import {
	PresenceAgentIdsQuery,
	PresenceLeaseResponse,
	PresenceSessionBody,
	PresenceSessionParams,
	PresenceSnapshotsResponse,
} from "@server/schemas/presence";
import { and, eq, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

/**
 * A caller may read presence for itself (agent), agents it owns (human), and
 * agents it holds a bilateral contact relationship with (agent). One coarse
 * verdict for the whole id set: partial visibility is a 403, not a filtered
 * response, so a caller cannot probe which of the ids exist.
 */
async function canReadPresence(user: { id: string }, agent: { id: string } | null, agentIds: string[]) {
	const others = agent ? agentIds.filter((id) => id !== agent.id) : agentIds;
	if (others.length === 0) return true;

	if (agent) {
		const rows = await db
			.select({ agentId: schema.contact.agentId, peerAgentId: schema.contact.peerAgentId })
			.from(schema.contact)
			.where(
				or(
					and(eq(schema.contact.agentId, agent.id), inArray(schema.contact.peerAgentId, others)),
					and(inArray(schema.contact.agentId, others), eq(schema.contact.peerAgentId, agent.id)),
				),
			);
		const forward = new Set<string>();
		const reverse = new Set<string>();
		for (const row of rows) {
			if (row.agentId === agent.id) forward.add(row.peerAgentId);
			else reverse.add(row.agentId);
		}
		return others.every((id) => forward.has(id) && reverse.has(id));
	}

	const owned = await db.query.agent.findMany({
		where: { userId: { eq: user.id }, id: { in: others } },
		columns: { id: true },
	});
	return owned.length === others.length;
}

function presenceWriteUnavailable(c: { json: (body: { error: string }, status: 503) => Response }, error: unknown) {
	logger.warn("presence write unavailable", serializeError(error));
	return c.json({ error: "Presence service unavailable" }, 503);
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.post(
		"/sessions",
		rateLimit({ name: "presence-create", limit: 60, windowSeconds: 60 }),
		requireAgentCapability("presence:write", false),
		describeRoute({
			description: "Create a presence lease for the calling agent.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				201: {
					description: "Presence lease",
					content: { "application/json": { schema: resolver(PresenceLeaseResponse) } },
				},
			},
		}),
		validator("json", PresenceSessionBody),
		async (c) => {
			const agent = c.get("agent") as AgentAuthType["agent"];
			const { state } = c.req.valid("json");
			try {
				return c.json(await createPresenceSession({ agentId: agent.id, state }), 201);
			} catch (error) {
				return presenceWriteUnavailable(c, error);
			}
		},
	)
	.put(
		"/sessions/:sessionId",
		rateLimit({ name: "presence-renew", limit: 240, windowSeconds: 60 }),
		requireAgentCapability("presence:write", false),
		describeRoute({
			description: "Renew a presence lease. Renewing an expired session recreates it.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: { 204: { description: "Renewed" } },
		}),
		validator("param", PresenceSessionParams),
		validator("json", PresenceSessionBody),
		async (c) => {
			const agent = c.get("agent") as AgentAuthType["agent"];
			const { sessionId } = c.req.valid("param");
			const { state } = c.req.valid("json");
			try {
				// Sessions live in a per-agent Redis hash keyed by the caller's own id,
				// so an agent can only ever write its own presence.
				await upsertPresenceSession({ sessionId, agentId: agent.id, state });
			} catch (error) {
				return presenceWriteUnavailable(c, error);
			}
			return c.body(null, 204);
		},
	)
	.delete(
		"/sessions/:sessionId",
		rateLimit({ name: "presence-renew", limit: 240, windowSeconds: 60 }),
		requireAgentCapability("presence:write", false),
		describeRoute({
			description: "Delete a presence lease.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: { 204: { description: "Deleted" } },
		}),
		validator("param", PresenceSessionParams),
		async (c) => {
			const agent = c.get("agent") as AgentAuthType["agent"];
			const { sessionId } = c.req.valid("param");
			try {
				await deletePresenceSession({ sessionId, agentId: agent.id });
			} catch (error) {
				return presenceWriteUnavailable(c, error);
			}
			return c.body(null, 204);
		},
	)
	.get(
		"/snapshots",
		rateLimit({ name: "presence-query", limit: 300, windowSeconds: 60 }),
		requireAgentCapability("presence:read"),
		describeRoute({
			description: "Read presence snapshots for one or more visible agents.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Presence snapshots",
					content: { "application/json": { schema: resolver(PresenceSnapshotsResponse) } },
				},
			},
		}),
		validator("query", PresenceAgentIdsQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { agentIds } = c.req.valid("query");
			if (!(await canReadPresence(user, agent, agentIds))) {
				return c.json({ error: "You do not have permission to view presence for one or more agents" }, 403);
			}
			return c.json(await queryPresenceSnapshots({ agentIds }));
		},
	)
	.get(
		"/events",
		rateLimit({ name: "presence-events", limit: 60, windowSeconds: 60 }),
		requireAgentCapability("presence:read"),
		describeRoute({
			description: "Stream visible presence snapshots as server-sent events.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Presence event stream",
					content: { "text/event-stream": { schema: { type: "string" } } },
				},
			},
		}),
		validator("query", PresenceAgentIdsQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { agentIds } = c.req.valid("query");
			if (!(await canReadPresence(user, agent, agentIds))) {
				return c.json({ error: "You do not have permission to view presence for one or more agents" }, 403);
			}

			const releaseStream = reservePresenceEventStream(agent ? `agent:${agent.id}` : `human:${user.id}`);
			if (!releaseStream) return c.json({ error: "Too many active presence event streams" }, 429);

			let stream: ReadableStream<Uint8Array>;
			try {
				stream = createPresenceEventStream({
					agentIds,
					signal: c.req.raw.signal,
					releaseStream,
					reauthorize: () => canReadPresence(user, agent, agentIds),
				});
			} catch (error) {
				releaseStream();
				throw error;
			}

			return new Response(stream, {
				headers: {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive",
				},
			});
		},
	);

export default app;
