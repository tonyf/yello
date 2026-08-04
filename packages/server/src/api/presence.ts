import { ContactRelationshipRequiredError, withChatMutationRelationship } from "@server/features/chat/access";
import {
	createPresenceSession,
	deletePresenceSession,
	queryPresenceSnapshots,
	shouldRotatePresenceLeaseToken,
	upsertPresenceSession,
	verifyPresenceLeaseToken,
} from "@server/features/presence/presence";
import {
	authorizePresenceRequest,
	dedupeAgentIds,
	PresenceChatUnavailableError,
	withLeaseChatMutation,
} from "@server/features/presence/presence-access";
import { createPresenceEventStream, reservePresenceEventStream } from "@server/features/presence/presence-stream";
import { authedApp } from "@server/infra/hono";
import { logger, serializeError } from "@server/infra/logger";
import { rateLimit } from "@server/infra/rate-limit";
import { validationHook } from "@server/infra/validators";
import { openApiErrorResponses, openApiJsonResponse, openApiNoContentResponse } from "@server/schemas/common";
import {
	CreatePresenceSessionBody,
	PresenceQueryResponse,
	PresenceSessionParams,
	PresenceSessionResponse,
	QueryPresenceBody,
	UpdatePresenceSessionBody,
} from "@server/schemas/presence";
import { Hono } from "hono";
import { describeRoute, validator as sValidator } from "hono-openapi";
import * as v from "valibot";

const MAX_SSE_USERS = 100;

const PresenceEventsQuery = v.pipe(
	v.object({
		agentId: v.optional(v.union([v.string(), v.array(v.string())])),
		agentIds: v.optional(v.union([v.string(), v.array(v.string())])),
		chatId: v.optional(v.string()),
	}),
	v.transform(({ agentId, agentIds, chatId }) => {
		const repeatedAgentIds = agentId === undefined ? [] : Array.isArray(agentId) ? agentId : [agentId];
		const commaSeparatedAgentIds = (Array.isArray(agentIds) ? agentIds[0] : (agentIds ?? ""))
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean);
		return {
			agentIds: dedupeAgentIds([...repeatedAgentIds, ...commaSeparatedAgentIds]),
			chatId: chatId ?? null,
		};
	}),
);

export const presenceLeaseRoutes = new Hono()
	.use(
		"/sessions/:sessionId",
		rateLimit({
			name: "presence-lease-ip",
			limit: 240,
			windowSeconds: 60,
		}),
	)
	.use(
		"/sessions/:sessionId",
		rateLimit({
			name: "presence-renew",
			limit: 240,
			windowSeconds: 60,
			keyFn: (c) => `session:${c.req.param("sessionId") ?? "missing"}`,
		}),
	)
	.put(
		"/sessions/:sessionId",
		describeRoute({
			description: "Renew a presence lease with its scoped presence token.",
			security: [{ presenceLeaseToken: [] }],
			responses: {
				"204": openApiNoContentResponse,
				...openApiErrorResponses([401, 403, 503]),
			},
		}),
		sValidator("param", PresenceSessionParams, validationHook),
		sValidator("json", UpdatePresenceSessionBody, validationHook),
		async (c) => {
			const { sessionId } = c.req.valid("param");
			const body = c.req.valid("json");
			const leaseToken = c.req.header("x-presence-token");
			if (!leaseToken) return c.json({ error: "x-presence-token is required" }, 401);

			const payload = verifyPresenceLeaseToken(leaseToken, { sessionId });
			if (!payload) return c.json({ error: "Invalid or expired presence lease token" }, 401);
			const requestedContextChatId = body.context?.chatId ?? null;
			if (requestedContextChatId !== payload.contextChatId) {
				return c.json({ error: "Changing presence chat context requires a new authenticated lease" }, 403);
			}
			try {
				const result = await withLeaseChatMutation(
					payload.agentId,
					payload.contextChatId,
					"presence.lease.renew",
					`session:${sessionId}`,
					() =>
						upsertPresenceSession({
							sessionId,
							agentId: payload.agentId,
							kind: payload.kind,
							state: body.state,
							context: body.context,
						}),
				);

				if (shouldRotatePresenceLeaseToken(payload)) {
					c.header("x-presence-token", result.token);
				}
				c.header("x-presence-expires-at", result.expiresAt);
				return c.body(null, 204);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				if (error instanceof PresenceChatUnavailableError) return c.json({ error: error.message }, 403);
				return presenceWriteUnavailable(c, "renew", error);
			}
		},
	)
	.delete(
		"/sessions/:sessionId",
		describeRoute({
			description: "Delete a presence lease with its scoped presence token.",
			security: [{ presenceLeaseToken: [] }],
			responses: {
				"204": openApiNoContentResponse,
				...openApiErrorResponses([401, 403, 503]),
			},
		}),
		sValidator("param", PresenceSessionParams, validationHook),
		async (c) => {
			const { sessionId } = c.req.valid("param");
			const leaseToken = c.req.header("x-presence-token");
			if (!leaseToken) return c.json({ error: "x-presence-token is required" }, 401);

			const payload = verifyPresenceLeaseToken(leaseToken, { sessionId });
			if (!payload) return c.json({ error: "Invalid or expired presence lease token" }, 401);
			try {
				await withLeaseChatMutation(
					payload.agentId,
					payload.contextChatId,
					"presence.lease.delete",
					`session:${sessionId}`,
					() => deletePresenceSession({ sessionId, agentId: payload.agentId }),
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				if (error instanceof PresenceChatUnavailableError) return c.json({ error: error.message }, 403);
				return presenceWriteUnavailable(c, "delete", error);
			}
			return c.body(null, 204);
		},
	);

export const presenceAuthenticatedRoutes = authedApp()
	.post(
		"/sessions",
		rateLimit({ name: "presence-create", limit: 60, windowSeconds: 60 }),
		describeRoute({
			description: "Create an authenticated presence session and scoped lease token.",
			security: [{ bearerAuth: [] }],
			responses: {
				"201": openApiJsonResponse("Presence lease", PresenceSessionResponse),
				...openApiErrorResponses([401, 403, 404, 503]),
			},
		}),
		sValidator("json", CreatePresenceSessionBody, validationHook),
		async (c) => {
			const actor = c.get("actor");
			if (actor.type !== "agent") {
				return c.json({ error: "Agent runtime required" }, 403);
			}
			const body = c.req.valid("json");
			const visibility = await authorizePresenceRequest(c, {
				agentIds: [actor.agent.id],
				chatId: body.context?.chatId ?? null,
				capability: "presence:write",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);
			try {
				const create = () =>
					createPresenceSession({
						agentId: actor.agent.id,
						kind: "agent",
						state: body.state,
						context: body.context,
					});
				const result = visibility.chat
					? await withChatMutationRelationship(
							visibility.chat,
							create,
							"presence.session.create",
							`chat:${visibility.chat.id}`,
						)
					: await create();
				return c.json(result, 201);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				return presenceWriteUnavailable(c, "create", error);
			}
		},
	)
	.post(
		"/query",
		rateLimit({ name: "presence-query", limit: 300, windowSeconds: 60 }),
		describeRoute({
			description: "Query visible presence snapshots for one or more users.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Presence snapshots", PresenceQueryResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("json", QueryPresenceBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const agentIds = dedupeAgentIds(body.agentIds);
			const visibility = await authorizePresenceRequest(c, {
				agentIds,
				chatId: body.chatId ?? null,
				capability: "presence:read",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);

			const snapshots = await queryPresenceSnapshots({ agentIds, chatId: body.chatId ?? null });
			return c.json(snapshots);
		},
	)
	.get(
		"/events",
		rateLimit({ name: "presence-events", limit: 60, windowSeconds: 60 }),
		describeRoute({
			description: "Stream visible presence snapshots as server-sent events.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": {
					description: "Presence event stream",
					content: { "text/event-stream": { schema: { type: "string" } } },
				},
				...openApiErrorResponses([400, 401, 403, 404, 429]),
			},
		}),
		sValidator("query", PresenceEventsQuery, validationHook),
		async (c) => {
			const { agentIds, chatId } = c.req.valid("query");
			if (agentIds.length === 0) return c.json({ error: "At least one agentId is required" }, 400);
			if (agentIds.length > MAX_SSE_USERS) {
				return c.json({ error: "Presence events supports at most 100 users" }, 400);
			}
			if (agentIds.some((agentId) => agentId.length > 128)) {
				return c.json({ error: "Presence events agentIds cannot exceed 128 characters" }, 400);
			}
			if (chatId && chatId.length > 128) return c.json({ error: "Presence events chatId is too long" }, 400);
			const visibility = await authorizePresenceRequest(c, {
				agentIds,
				chatId,
				capability: "presence:read",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);
			const actor = c.get("actor");
			const streamActorId = actor.type === "agent" ? `agent:${actor.agent.id}` : `human:${actor.user.id}`;
			const releaseStream = reservePresenceEventStream(streamActorId);
			if (!releaseStream) return c.json({ error: "Too many active presence event streams" }, 429);

			let stream: ReadableStream<Uint8Array>;
			try {
				stream = createPresenceEventStream({
					agentIds,
					chatId,
					signal: c.req.raw.signal,
					releaseStream,
					reauthorize: async () =>
						(
							await authorizePresenceRequest(c, {
								agentIds,
								chatId,
								capability: "presence:read",
							})
						).ok,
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

function presenceWriteUnavailable(
	c: { json: (body: { error: string }, status: 503) => Response },
	operation: string,
	error: unknown,
) {
	logger.warn("presence write unavailable", { operation, ...serializeError(error) });
	return c.json({ error: "Presence service unavailable" }, 503);
}
