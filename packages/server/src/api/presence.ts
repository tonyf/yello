import { listManagedAgentUserIds } from "@server/lib/agents/agent-ownership";
import type { AuthenticatedAuthType } from "@server/lib/auth/auth";
import { agentSessionHasCapability } from "@server/lib/auth/auth";
import {
	assertChatMutationAllowed,
	ContactRelationshipRequiredError,
	canAccessChat,
	capabilityError,
	getAgentChatCommunicationScope,
	getChatDetail,
	isChatParticipant,
	withChatMutationRelationship,
} from "@server/lib/chat/chats";
import {
	addPresenceInvalidationListener,
	createPresenceSession,
	decrementPresenceActiveStreams,
	deletePresenceSession,
	incrementPresenceActiveStreams,
	type PresenceKind,
	queryPresenceSnapshots,
	shouldRotatePresenceLeaseToken,
	upsertPresenceSession,
	verifyPresenceLeaseToken,
} from "@server/lib/chat/presence";
import { authedApp } from "@server/lib/platform/hono";
import { logger, serializeError } from "@server/lib/platform/logger";
import { rateLimit } from "@server/lib/platform/rate-limit";
import { validationHook } from "@server/lib/platform/validators";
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
const SSE_RECONCILE_MS = 60_000;
const SSE_KEEPALIVE_MS = 25_000;
const SSE_INVALIDATION_BATCH_MS = 100;
const MAX_SSE_STREAMS_PER_USER = 10;
const activeEventStreamsByUser = new Map<string, number>();

const PresenceEventsQuery = v.pipe(
	v.object({
		userId: v.optional(v.union([v.string(), v.array(v.string())])),
		userIds: v.optional(v.union([v.string(), v.array(v.string())])),
		chatId: v.optional(v.string()),
	}),
	v.transform(({ userId, userIds, chatId }) => {
		const repeatedUserIds = userId === undefined ? [] : Array.isArray(userId) ? userId : [userId];
		const commaSeparatedUserIds = (Array.isArray(userIds) ? userIds[0] : (userIds ?? ""))
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean);
		return {
			userIds: dedupeUserIds([...repeatedUserIds, ...commaSeparatedUserIds]),
			chatId: chatId ?? null,
		};
	}),
);

type VisibilityResult =
	| { ok: true; chat: Awaited<ReturnType<typeof getChatDetail>> | null }
	| { ok: false; status: 403 | 404; error: string };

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
					payload.userId,
					payload.contextChatId,
					"presence.lease.renew",
					`session:${sessionId}`,
					() =>
						upsertPresenceSession({
							sessionId,
							userId: payload.userId,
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
					payload.userId,
					payload.contextChatId,
					"presence.lease.delete",
					`session:${sessionId}`,
					() => deletePresenceSession({ sessionId, userId: payload.userId }),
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
			const caller = c.get("user");
			const body = c.req.valid("json");
			const visibility = await authorizePresenceRequest(c, {
				userIds: [caller.id],
				chatId: body.context?.chatId ?? null,
				capability: "presence:write",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);
			const kind = derivePresenceKind(c);
			try {
				const create = () =>
					createPresenceSession({
						userId: caller.id,
						kind,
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
			const userIds = dedupeUserIds(body.userIds);
			const visibility = await authorizePresenceRequest(c, {
				userIds,
				chatId: body.chatId ?? null,
				capability: "presence:read",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);

			const snapshots = await queryPresenceSnapshots({ userIds, chatId: body.chatId ?? null });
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
			const { userIds, chatId } = c.req.valid("query");
			if (userIds.length === 0) return c.json({ error: "At least one userId is required" }, 400);
			if (userIds.length > MAX_SSE_USERS) {
				return c.json({ error: "Presence events supports at most 100 users" }, 400);
			}
			if (userIds.some((userId) => userId.length > 128)) {
				return c.json({ error: "Presence events userIds cannot exceed 128 characters" }, 400);
			}
			if (chatId && chatId.length > 128) return c.json({ error: "Presence events chatId is too long" }, 400);
			const visibility = await authorizePresenceRequest(c, {
				userIds,
				chatId,
				capability: "presence:read",
			});
			if (!visibility.ok) return c.json({ error: visibility.error }, visibility.status);
			const caller = c.get("user");
			const releaseStream = reservePresenceEventStream(caller.id);
			if (!releaseStream) return c.json({ error: "Too many active presence event streams" }, 429);

			let stream: ReadableStream<Uint8Array>;
			try {
				stream = createPresenceEventStream({
					userIds,
					chatId,
					signal: c.req.raw.signal,
					releaseStream,
					reauthorize: async () =>
						(
							await authorizePresenceRequest(c, {
								userIds,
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

class PresenceChatUnavailableError extends Error {
	constructor() {
		super("Presence chat context is no longer available");
		this.name = "PresenceChatUnavailableError";
	}
}

async function withLeaseChatMutation<T>(
	userId: string,
	chatId: string | null,
	operation: string,
	operationRef: string,
	callback: () => Promise<T>,
) {
	if (!chatId) return callback();
	const chat = await getChatDetail(chatId);
	if (!chat || !isChatParticipant(chat, userId)) throw new PresenceChatUnavailableError();
	return withChatMutationRelationship(chat, callback, operation, operationRef);
}
function derivePresenceKind(c: {
	get: (key: "user" | "agentSession") => AuthenticatedAuthType["user"] | AuthenticatedAuthType["agentSession"];
}): PresenceKind {
	const user = c.get("user") as AuthenticatedAuthType["user"];
	return c.get("agentSession") || user.role === "agent" ? "agent" : "web";
}

async function authorizePresenceRequest(
	c: { get: (key: "user" | "agentSession") => AuthenticatedAuthType["user"] | AuthenticatedAuthType["agentSession"] },
	input: { userIds: string[]; chatId?: string | null; capability: "presence:read" | "presence:write" },
): Promise<VisibilityResult> {
	const caller = c.get("user") as AuthenticatedAuthType["user"];
	const agentSession = c.get("agentSession") as AuthenticatedAuthType["agentSession"];
	const userIds = dedupeUserIds(input.userIds);
	// Leases always target the caller, and self-only queries target no one else, so
	// runtime grants constrained to { scope: "self" } must authorize them.
	const isSelf = userIds.every((userId) => userId === caller.id);
	let chat: Awaited<ReturnType<typeof getChatDetail>> | null = null;
	let communicationScope: "internal" | "contacts" | undefined;

	if (input.chatId) {
		chat = await getChatDetail(input.chatId);
		if (!chat) return { ok: false, status: 404, error: "Chat not found" };
		communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
		if (input.capability === "presence:write" && !isChatParticipant(chat, caller.id)) {
			return { ok: false, status: 403, error: "Only chat participants can publish presence for this chat" };
		}
		if (!(await canAccessChat(caller, chat, { agentSession }))) {
			return { ok: false, status: 403, error: "You do not have permission to view this chat" };
		}
		try {
			await assertChatMutationAllowed(chat);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) {
				return { ok: false, status: 403, error: "You do not have permission to view presence for this chat" };
			}
			throw error;
		}
	}

	if (
		agentSession &&
		!agentSessionHasCapability(agentSession, input.capability, {
			scope: isSelf ? "self" : chat ? "owner" : undefined,
			communicationScope,
			isSelf,
		})
	) {
		return { ok: false, status: 403, error: capabilityError(input.capability).error };
	}

	const visible = await getVisiblePresenceUserIds({ callerId: caller.id, userIds, chat });
	const unauthorized = userIds.filter((userId) => !visible.has(userId));
	if (unauthorized.length > 0) {
		return { ok: false, status: 403, error: "You do not have permission to view presence for one or more users" };
	}

	return { ok: true, chat };
}

async function getVisiblePresenceUserIds(input: {
	callerId: string;
	userIds: string[];
	chat: Awaited<ReturnType<typeof getChatDetail>> | null;
}) {
	const visible = new Set<string>();
	for (const userId of input.userIds) {
		if (userId === input.callerId) visible.add(userId);
	}

	if (input.chat) {
		for (const userId of input.userIds) {
			if (isChatParticipant(input.chat, userId)) visible.add(userId);
		}
	}

	const candidates = input.userIds.filter((userId) => !visible.has(userId));
	if (candidates.length === 0) return visible;

	const managedAgentUserIds = new Set(await listManagedAgentUserIds(input.callerId));
	for (const userId of candidates) {
		if (managedAgentUserIds.has(userId)) visible.add(userId);
	}
	const withoutAdminVisibility = candidates.filter((userId) => !visible.has(userId));
	if (withoutAdminVisibility.length === 0) return visible;

	await Promise.all(
		withoutAdminVisibility.map(async (userId) => {
			try {
				await assertChatMutationAllowed({ userAId: input.callerId, userBId: userId });
				visible.add(userId);
			} catch (error) {
				if (!(error instanceof ContactRelationshipRequiredError)) throw error;
			}
		}),
	);

	return visible;
}

function dedupeUserIds(userIds: string[]) {
	return Array.from(new Set(userIds));
}

function createPresenceEventStream(input: {
	userIds: string[];
	chatId: string | null;
	signal: AbortSignal;
	releaseStream: () => void;
	reauthorize: () => Promise<boolean>;
}) {
	const encoder = new TextEncoder();
	const watched = new Set(input.userIds);
	let cleanup: (() => void) | null = null;
	let keepalive: ReturnType<typeof setInterval> | null = null;
	let reconcile: ReturnType<typeof setInterval> | null = null;
	let invalidationBatch: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;
	let lastAvailable: boolean | null = null;
	let pendingSnapshotEvent: string | null = null;
	let pendingSnapshotUserIds = new Set<string>();
	const dirtyUserIds = new Set<string>();
	let snapshotTask: Promise<void> | null = null;
	let closeStream = () => {};
	let authorizationRevision = 0;
	let streamReleased = false;
	const releaseStream = () => {
		if (streamReleased) return;
		streamReleased = true;
		input.releaseStream();
	};

	return new ReadableStream<Uint8Array>({
		start(controller) {
			incrementPresenceActiveStreams();

			const write = (chunk: string) => {
				if (!stopped) controller.enqueue(encoder.encode(chunk));
			};
			const sendEvent = (event: string, data: unknown) => {
				write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			};
			const sendSnapshot = async (event: string, userIds: string[]) => {
				while (!stopped) {
					const checkedRevision = authorizationRevision;
					if (!(await input.reauthorize())) {
						sendEvent("presence-revoked", {
							userIds: input.userIds,
							chatId: input.chatId,
						});
						closeStream();
						return;
					}
					let snapshot = await queryPresenceSnapshots({ userIds, chatId: input.chatId });
					if (!snapshot.available && userIds.length < input.userIds.length) {
						snapshot = {
							...snapshot,
							snapshots: input.userIds.map((userId) => ({
								userId,
								status: "unknown",
								state: null,
								kind: null,
								...(input.chatId ? { chatStatus: "unknown" as const } : {}),
							})),
						};
					} else if (lastAvailable === false && snapshot.available && userIds.length < input.userIds.length) {
						// A partial invalidation detected recovery. Refresh the full subscription once so
						// users marked unknown during the outage do not remain stale until reconciliation.
						snapshot = await queryPresenceSnapshots({ userIds: input.userIds, chatId: input.chatId });
					}
					// Contact removal dispatches this marker synchronously. If it landed
					// during either async read, discard the snapshot and reauthorize it
					// against the new relationship state before emitting any peer data.
					if (checkedRevision !== authorizationRevision) continue;
					if (lastAvailable !== null && lastAvailable !== snapshot.available) {
						sendEvent(snapshot.available ? "presence-recovered" : "presence-degraded", {
							available: snapshot.available,
							asOf: snapshot.asOf,
						});
					}
					lastAvailable = snapshot.available;
					sendEvent(event, snapshot);
					return;
				}
			};
			const queueSnapshot = (event: string, userIds: string[]) => {
				if (stopped) return;
				if (!pendingSnapshotEvent) {
					pendingSnapshotEvent = event;
					pendingSnapshotUserIds = new Set(userIds);
				} else if (pendingSnapshotEvent === "presence" && event === "presence") {
					for (const userId of userIds) pendingSnapshotUserIds.add(userId);
				} else if (event !== "presence") {
					pendingSnapshotEvent = event;
					pendingSnapshotUserIds = new Set(input.userIds);
				}
				if (snapshotTask) return;
				snapshotTask = (async () => {
					while (!stopped && pendingSnapshotEvent) {
						const nextEvent = pendingSnapshotEvent;
						const nextUserIds = [...pendingSnapshotUserIds];
						pendingSnapshotEvent = null;
						pendingSnapshotUserIds.clear();
						try {
							await sendSnapshot(nextEvent, nextUserIds);
						} catch (error) {
							sendEvent("presence-degraded", {
								available: false,
								error: error instanceof Error ? error.message : "unknown",
							});
						}
					}
				})().finally(() => {
					snapshotTask = null;
					if (!stopped && pendingSnapshotEvent) {
						queueSnapshot(pendingSnapshotEvent, [...pendingSnapshotUserIds]);
					}
				});
			};
			closeStream = () => {
				if (stopped) return;
				stopped = true;
				cleanup?.();
				if (keepalive) clearInterval(keepalive);
				if (reconcile) clearInterval(reconcile);
				if (invalidationBatch) clearTimeout(invalidationBatch);
				decrementPresenceActiveStreams();
				releaseStream();
				controller.close();
			};

			cleanup = addPresenceInvalidationListener((event) => {
				if (!watched.has(event.userId)) return;
				if (event.authorizationChanged) authorizationRevision += 1;
				dirtyUserIds.add(event.userId);
				if (invalidationBatch) return;
				invalidationBatch = setTimeout(() => {
					invalidationBatch = null;
					const userIds = [...dirtyUserIds];
					dirtyUserIds.clear();
					queueSnapshot("presence", userIds);
				}, SSE_INVALIDATION_BATCH_MS);
			});
			keepalive = setInterval(() => write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
			reconcile = setInterval(() => queueSnapshot("presence-reconcile", input.userIds), SSE_RECONCILE_MS);
			input.signal.addEventListener("abort", closeStream, { once: true });
			queueSnapshot("presence-initial", input.userIds);
		},
		cancel() {
			if (cleanup) cleanup();
			if (keepalive) clearInterval(keepalive);
			if (reconcile) clearInterval(reconcile);
			if (invalidationBatch) clearTimeout(invalidationBatch);
			if (!stopped) {
				stopped = true;
				decrementPresenceActiveStreams();
			}
			releaseStream();
		},
	});
}

function reservePresenceEventStream(userId: string) {
	const current = activeEventStreamsByUser.get(userId) ?? 0;
	if (current >= MAX_SSE_STREAMS_PER_USER) return null;
	activeEventStreamsByUser.set(userId, current + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const remaining = Math.max(0, (activeEventStreamsByUser.get(userId) ?? 1) - 1);
		if (remaining === 0) activeEventStreamsByUser.delete(userId);
		else activeEventStreamsByUser.set(userId, remaining);
	};
}

function presenceWriteUnavailable(
	c: { json: (body: { error: string }, status: 503) => Response },
	operation: string,
	error: unknown,
) {
	logger.warn("presence write unavailable", { operation, ...serializeError(error) });
	return c.json({ error: "Presence service unavailable" }, 503);
}
