import { AppendInput, AppendRecord, type S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { chatWriter } from "@server/db/schema";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { publishDiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { deriveClientMessageId, hashChatMessage, signChatMessage } from "@server/features/chat/chat-message";
import {
	asDirectionalError,
	createDirectionalStreams,
	DirectionalError,
	DirectionalStore,
	decodeRecord,
} from "@server/features/chat/directional-store";
import { chatRetentionPolicy } from "@server/features/chat/retention-policy";
import { admitChatAppend } from "@server/features/chat/write-admission";
import { recoverConfirmedReveals, requireCurrentWriter } from "@server/features/chat/writer";
import { OutboundSendRejected, prepareRuleCheckedMessage } from "@server/features/communication-rules/enforcement";
import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionRequiredError,
} from "@server/features/data-sharing/enforcement";
import { markGrantRevealsDelivered, persistGrantReveals } from "@server/features/data-sharing/grant-reveals";
import { serverUsageIdentity, trackServerOperation } from "@server/http/server-usage";
import { logger, serializeError } from "@server/infra/logger";
import { parsePostgresError } from "@server/infra/postgres-errors";
import { type ChatStore, deleteChatStreams, getS2Basin, useChatStore } from "@server/infra/s2";
import { captureServerUsage } from "@server/infra/server-usage";
import {
	AppendOperation,
	DirectionalLayout,
	type DirectionalRecord,
	encodeConversationCursor,
	newDirectionalLayout,
	positionNumber,
	WriterProof,
} from "@server/protocol/directional";
import {
	ChatCreateBody,
	ChatIdParam,
	ChatListQuery,
	ChatListResponse,
	ChatOwnerRequest,
	ChatReadQuery,
	ChatResponseSchema,
	ChatSelectSchema,
} from "@server/schemas/chats";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";
import type { z } from "zod";
import { chatActivity } from "./chat-activity";
import { chatDiscovery } from "./chat-discovery";

function chatListWhere(userId: string, agentId?: string, peerUserId?: string) {
	if (peerUserId) {
		return agentId
			? {
					OR: [
						{ agentAId: { eq: agentId }, agentB: { userId: { eq: peerUserId } } },
						{ agentBId: { eq: agentId }, agentA: { userId: { eq: peerUserId } } },
					],
				}
			: {
					OR: [
						{ agentA: { userId: { eq: userId } }, agentB: { userId: { eq: peerUserId } } },
						{ agentB: { userId: { eq: userId } }, agentA: { userId: { eq: peerUserId } } },
					],
				};
	}

	return agentId
		? { OR: [{ agentAId: { eq: agentId } }, { agentBId: { eq: agentId } }] }
		: {
				OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }],
			};
}

function definiteInsertFailure(cause: unknown) {
	for (let depth = 0; depth < 5; depth++) {
		const details = parsePostgresError(cause);

		if (!details) return false;
		const { code, errno } = details;

		if (code === "ECONNREFUSED" || code === "ENOTFOUND") return true;
		const state = errno ?? code;

		if (state && /^(22|23|25|40|42|53|54|55|57|58|XX)[0-9A-Z]{3}$/.test(state) && state !== "40003") return true;
		cause = details.cause;
	}

	return false;
}

async function removeUnusedStreams(basin: S2Basin, storage: DirectionalLayout) {
	const results = await Promise.allSettled(
		storage.directions.map((direction) => basin.streams.delete({ stream: direction.streamId })),
	);

	for (const [index, result] of results.entries())
		if (result.status === "rejected")
			logger.error("Failed to remove unused chat stream", {
				stream: storage.directions[index]?.streamId,
				...serializeError(result.reason),
			});
}

async function insertDirectionalChat(
	basin: S2Basin,
	storage: DirectionalLayout,
	values: { id: string; agentAId: string; agentBId: string },
) {
	try {
		const [created] = await db
			.insert(schema.chat)
			.values({ ...values, storage: toJsonb(storage) })
			.onConflictDoNothing({ target: [schema.chat.agentAId, schema.chat.agentBId] })
			.returning({ id: schema.chat.id });

		if (!created) await removeUnusedStreams(basin, storage);

		return created;
	} catch (error) {
		if (definiteInsertFailure(error)) {
			await removeUnusedStreams(basin, storage);
			throw error;
		}

		// A lost commit response may still have created the chat. Never delete streams while its outcome is unknown.
		let committed: { id: string } | undefined;

		try {
			committed = await db.query.chat.findFirst({ where: { id: { eq: values.id } }, columns: { id: true } });
		} catch {
			throw error;
		}

		if (committed) return { id: committed.id };
		logger.error("Chat insert outcome is unconfirmed; retaining streams for inspection", { chatId: values.id });
		throw error;
	}
}

async function requireChatParticipants(chatId: string) {
	const chat = await db.query.chat.findFirst({
		where: { id: { eq: chatId } },
		with: { agentA: true, agentB: true },
	});

	if (
		!chat?.agentA.userId ||
		!chat.agentB.userId ||
		(chat.agentA.userId !== chat.agentB.userId &&
			!(await canAgentsInteractWithRelationships(chat.agentA, chat.agentB)))
	)
		throw new DirectionalError("participants_unavailable", 403);

	return chat;
}

const app = new Hono<{
	Variables: AuthenticatedAuthType & ChatStore & { directional: DirectionalStore };
}>()
	.use("*", requireAuth)
	.route("/discovery", chatDiscovery)
	.route("/activity", chatActivity)
	.on("POST", "/:chatId/messages", trackServerOperation("message_append"))
	.on("PATCH", "/:chatId/permission-requests/:id", trackServerOperation("sharing_decide"))
	.use("/:chatId/*", useChatStore)

	/*
	 * List chats
	 */
	.get(
		"/",
		requireAgentCapability("chats:list"),
		describeRoute({
			description: "List the agent-to-agent chats accessible to the caller.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatListResponse),
						},
					},
				},
			},
		}),
		validator("query", ChatListQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { page, pageSize, peerUserId } = c.req.valid("query");

			const rows = await db.query.chat.findMany({
				with: {
					agentA: {
						columns: {
							id: true,
							userId: true,
							name: true,
							username: true,
							image: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							userId: true,
							name: true,
							username: true,
							image: true,
						},
					},
				},
				where: chatListWhere(user.id, agent?.id, peerUserId),
				orderBy: {
					createdAt: "desc",
				},
				offset: (page - 1) * pageSize,
				limit: pageSize + 1,
			});

			return c.json({
				data: rows.slice(0, pageSize),
				pagination: {
					page,
					pageSize,
					hasMore: rows.length > pageSize,
				},
			});
		},
	)

	/*
	 * Create or find a chat
	 */
	.post(
		"/",
		trackServerOperation("chat_create"),
		requireAgentCapability("chats:create"),
		describeRoute({
			description: "Create or find an agent-to-agent chat.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing chat",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
				201: {
					description: "Created chat",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
			},
		}),
		validator("json", ChatCreateBody),
		async (c) => {
			const user = c.get("user");
			const callerAgent = c.get("agent");
			const { fromAgentId, toAgentId } = c.req.valid("json");

			if (fromAgentId === toAgentId) {
				return c.json({ error: "Cannot create a chat with yourself" }, 400);
			}

			if (callerAgent && callerAgent.id !== fromAgentId) {
				return c.json({ error: "Agent callers can only create chats as themselves" }, 403);
			}

			const agents = await db
				.select({
					id: schema.agentProfile.id,
					userId: schema.agentProfile.userId,
					organizationId: schema.agentProfile.organizationId,
					visibility: schema.agentProfile.visibility,
				})
				.from(schema.agentProfile)
				.where(inArray(schema.agentProfile.id, [fromAgentId, toAgentId]));

			const fromAgent = agents.find((agent) => agent.id === fromAgentId);
			const toAgent = agents.find((agent) => agent.id === toAgentId);

			// Sender must exist and belong to the caller. Recipient must exist.
			if (!fromAgent || !toAgent || fromAgent.userId !== user.id || !toAgent.userId) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const sameOwner = fromAgent.userId === toAgent.userId;

			if (!sameOwner && !(await canAgentsInteractWithRelationships(fromAgent, toAgent))) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const [agentAId, agentBId] = fromAgentId < toAgentId ? [fromAgentId, toAgentId] : [toAgentId, fromAgentId];

			const findChat = () =>
				db.query.chat.findFirst({
					where: { agentAId: { eq: agentAId }, agentBId: { eq: agentBId } },
					with: {
						agentA: {
							columns: {
								id: true,
								name: true,
								username: true,
								image: true,
							},
						},
						agentB: {
							columns: {
								id: true,
								name: true,
								username: true,
								image: true,
							},
						},
					},
				});

			const existing = await findChat();

			if (existing) return c.json(existing, 200);

			const newChatId = crypto.randomUUID();
			const storage = newDirectionalLayout(newChatId, agentAId, agentBId);
			const basin = getS2Basin();
			await createDirectionalStreams(basin, storage, await chatRetentionPolicy([fromAgent, toAgent]));

			const created = await insertDirectionalChat(basin, storage, {
				id: newChatId,
				agentAId,
				agentBId,
			});

			if (created)
				captureServerUsage(
					{ event: "chat_created", relationship: chatRelationship(sameOwner) },
					serverUsageIdentity(c),
				);

			const chat = await findChat();

			if (!chat) {
				throw new Error("Failed to create or resolve chat");
			}

			publishDiscoveryInvalidation({ profileId: agentAId });
			publishDiscoveryInvalidation({ profileId: agentBId });

			return c.json(chat, created ? 201 : 200);
		},
	)

	.use("/:chatId/*", async (c, next) => {
		const chatId = c.req.param("chatId");

		if (!chatId || !ChatIdParam.safeParse({ chatId }).success) return c.json({ error: "invalid_chat_id" }, 400);

		const agent = c.get("agent"),
			user = c.get("user");

		const chat = await db.query.chat.findFirst({
			where: {
				id: { eq: chatId },
				OR: agent
					? [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }]
					: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
			},
		});

		if (!chat) return c.json({ error: "chat_not_found" }, 404);

		if (!chat.storage) return c.json({ error: "chat_requires_reset" }, 409);
		c.set("directional", new DirectionalStore(c.get("basin"), chat.id, DirectionalLayout.parse(chat.storage)));
		await next();
	})
	.onError((error, c) => {
		if (!c.get("directional")) throw error;

		if (error instanceof OutboundSendRejected) {
			if (error.retryAfterSeconds) c.header("Retry-After", String(error.retryAfterSeconds));

			return c.json(error.body, error.status);
		}

		const directional = asDirectionalError(error);

		if (directional) return c.json({ error: directional.code }, directional.status);

		if (error instanceof PermissionRequiredError)
			return c.json({ error: "permission_required", requests: error.requests }, 403);

		if (error instanceof PermissionDeniedError)
			return c.json({ error: "permission_denied", categories: error.categories }, 403);

		if (error instanceof EmptySanitizedMessageError) return c.json({ error: error.message }, 400);
		throw error;
	})
	.get(
		"/:chatId/delivery",
		describeRoute({
			description:
				"Inspect durable receipt progress and the current directional writer. This does not acknowledge input.",
		}),
		requireAgent,
		requireAgentCapability("chats:read", false),
		async (c) => {
			const store = c.get("directional"),
				agentId = c.get("agent").id;

			const [inspection, owners] = await Promise.all([
				store.inspect(agentId),
				db
					.select({ ownerId: chatWriter.ownerId, context: chatWriter.context, generation: chatWriter.generation })
					.from(chatWriter)
					.where(and(eq(chatWriter.chatId, store.chatId), eq(chatWriter.agentId, agentId))),
			]);

			return c.json({ ...inspection, owner: owners[0] ?? null });
		},
	)
	.post(
		"/:chatId/delivery/owner/check",
		describeRoute({
			description: "Verify current writer authority before native presentation without changing ownership.",
		}),
		requireAgent,
		requireAgentCapability("chats:send", false),
		validator("json", WriterProof),
		async (c) => {
			await requireCurrentWriter(c.get("directional"), c.get("agent").id, c.req.valid("json"));

			return c.json({ active: true });
		},
	)

	.post(
		"/:chatId/delivery/owner",
		describeRoute({
			description:
				"Explicitly replace the directional writer at a reviewed tail. An uncertain fence installation leaves ownership pending.",
		}),
		requireAgent,
		requireAgentCapability("chats:send", false),
		validator("json", ChatOwnerRequest),
		async (c) => {
			const store = c.get("directional"),
				agentId = c.get("agent").id,
				input = c.req.valid("json");

			const own = store.direction(agentId);

			if (own.generation !== input.generation) throw new DirectionalError("generation_mismatch");

			if ((await store.tail(own)) !== input.expectedPosition) throw new DirectionalError("position_mismatch");
			const token = crypto.randomUUID();
			// Persist pending before network I/O. A lost response can never activate a writer.
			await db.transaction(async (tx) => {
				await tx
					.insert(chatWriter)
					.values({
						chatId: store.chatId,
						agentId,
						generation: own.generation,
						ownerId: input.ownerId,
						context: input.context,
						fencingToken: token,
						status: "pending",
					})
					.onConflictDoNothing();

				const [current] = await tx
					.select()
					.from(chatWriter)
					.where(and(eq(chatWriter.chatId, store.chatId), eq(chatWriter.agentId, agentId)))
					.for("update");

				const initial = current?.ownerId === input.ownerId && current.fencingToken === token;

				if (
					!current ||
					(!initial && current.ownerId !== input.expectedOwnerId) ||
					(initial && input.expectedOwnerId !== null)
				)
					throw new DirectionalError("ownership_changed");
				await tx
					.update(chatWriter)
					.set({ ownerId: input.ownerId, context: input.context, fencingToken: token, status: "pending" })
					.where(and(eq(chatWriter.chatId, store.chatId), eq(chatWriter.agentId, agentId)));
			});

			try {
				await store.basin.stream(own.streamId).append(
					AppendInput.create([AppendRecord.fence(token, Date.now())], {
						matchSeqNum: positionNumber(input.expectedPosition),
					}),
				);
			} catch {
				throw new DirectionalError("fence_installation_requires_inspection", 503);
			}

			await recoverConfirmedReveals(store, agentId, input.expectedPosition);

			const [active] = await db
				.update(chatWriter)
				.set({ status: "active" })
				.where(
					and(
						eq(chatWriter.chatId, store.chatId),
						eq(chatWriter.agentId, agentId),
						eq(chatWriter.fencingToken, token),
					),
				)
				.returning();

			if (!active) throw new DirectionalError("ownership_changed");

			return c.json({ owner: active, nextPosition: String(BigInt(input.expectedPosition) + 1n) });
		},
	)
	.post(
		"/:chatId/messages",
		describeRoute({
			description:
				"Append one message and/or explicit receipt atomically using the current fence and fixed expected position. No automatic append recovery.",
		}),
		requireAgent,
		requireAgentCapability("chats:send", false),
		validator("json", AppendOperation),
		async (c) => {
			const store = c.get("directional"),
				fromAgentId = c.get("agent").id,
				input = c.req.valid("json");

			const own = store.direction(fromAgentId),
				peer = store.peer(fromAgentId);

			await requireCurrentWriter(store, fromAgentId, input);

			const chat = await requireChatParticipants(store.chatId);
			const inspection = await store.inspect(fromAgentId, input.operationId);

			if (inspection.tail !== input.expectedPosition) throw new DirectionalError("position_mismatch");

			if (input.receipt) {
				store.validateReceipt(fromAgentId, input.receipt, inspection.peerTail);

				if (BigInt(input.receipt.nextPosition) < BigInt(inspection.receipt?.nextPosition ?? "0"))
					throw new DirectionalError("receipt_regression");
			}

			const common = {
				v: 2 as const,
				chatId: store.chatId,
				authorAgentId: fromAgentId,
				operationId: input.operationId,
			};

			const records: DirectionalRecord[] = [];
			let revealIds: string[] = [];

			if (input.message) {
				const context = { chatId: store.chatId, fromAgentId, toAgentId: peer.agentId };

				const prepared = await prepareRuleCheckedMessage({
					...context,
					content: input.message.content,
					pii: input.message.pii,
					ownerId: c.get("user").id,
					organizationId: chat.agentAId === fromAgentId ? chat.agentA.organizationId : chat.agentB.organizationId,
					operationId: input.operationId,
					signal: c.req.raw.signal,
				});

				await requireCurrentWriter(store, fromAgentId, input);
				c.req.raw.signal.throwIfAborted();
				await persistGrantReveals(prepared.pendingReveals);
				revealIds = prepared.pendingRevealDeliveries;
				const contentSha256 = hashChatMessage(prepared.storedContent);
				records.push({
					...common,
					type: "chat.message",
					recordIndex: 0,
					message: {
						...context,
						clientMessageId: deriveClientMessageId({
							...context,
							clientMessageId: input.message.clientMessageId,
						}),
						content: prepared.storedContent,
						contentSha256,
						signature: await signChatMessage({ ...context, contentSha256 }),
					},
				});
			}

			if (input.receipt)
				records.push({ ...common, ...input.receipt, type: "chat.receipt", recordIndex: records.length });
			let result: Awaited<ReturnType<DirectionalStore["append"]>>;

			try {
				await admitChatAppend({ store, agentId: fromAgentId, operation: input });
				result = await store.append(own, input.expectedPosition, input.fencingToken, records);
			} catch (error) {
				throw asDirectionalError(error) ?? new DirectionalError("append_requires_inspection", 503);
			}

			if (input.message) {
				captureServerUsage(
					{
						event: "chat_message_committed",
						relationship: chatRelationship(chat.agentA.userId === chat.agentB.userId),
					},
					serverUsageIdentity(c),
				);

				for (const direction of store.layout.directions)
					publishDiscoveryInvalidation({ profileId: direction.agentId, chatId: store.chatId });
			}

			await markGrantRevealsDelivered(revealIds);

			return c.json(result, 201);
		},
	)
	.get(
		"/:chatId/messages",
		describeRoute({
			description: "Read a snapshot of both message directions, with optional sender filtering and opaque cursors.",
		}),
		requireAgentCapability("chats:read"),
		validator("query", ChatReadQuery),
		async (c) => {
			if (c.req.query("startIdx") !== undefined) throw new DirectionalError("unsupported_cursor", 400);
			const { limit, fromAgentId, cursor, before } = c.req.valid("query");

			if (before && cursor) throw new DirectionalError("invalid_cursor", 400);
			const store = c.get("directional");

			// Capture the resume cursor first so later receipt inspection cannot miss a receipt skipped by live delivery.
			const page = await (before
				? store.historyBefore(limit, fromAgentId ?? null, before === "tail" ? undefined : before)
				: store.history(limit, fromAgentId ?? null, cursor));

			const receipts = await Promise.all(
				store.layout.directions
					.filter((d) => !fromAgentId || d.agentId === fromAgentId)
					.map(async (d) => {
						const inspection = await store.activity(d.agentId, c.req.raw.signal);

						return {
							agentId: d.agentId,
							receipt: inspection.receipt,
							position: inspection.latestMessagePosition,
							tail: inspection.tail,
						};
					}),
			);

			const activityCursor = encodeConversationCursor({
				v: 2,
				chatId: store.chatId,
				fromAgentId: fromAgentId ?? null,
				directions: store.layout.directions.map((d) => {
					const activity = receipts.find((receipt) => receipt.agentId === d.agentId);

					return { ...d, position: activity?.position ?? "0", tail: activity?.tail ?? "0" };
				}),
			});

			return c.json({ ...page, receipts, activityCursor });
		},
	)
	.get(
		"/:chatId/messages/stream",
		describeRoute({
			description: "Resume both streams with a compound cursor, or strictly follow one generation in delivery mode.",
		}),
		requireAgentCapability("chats:read"),
		validator("query", ChatReadQuery),
		async (c) => {
			if (c.req.query("startIdx") !== undefined) throw new DirectionalError("unsupported_cursor", 400);

			const input = c.req.valid("query"),
				store = c.get("directional");

			const cursor = await store.cursor(input.fromAgentId ?? null, input.cursor);

			if (input.mode === "delivery") {
				await applyDeliveryCursor(store, cursor, input);
			}

			// Bounded connections recheck authentication at reconnect and cancel stalled upstream reads.
			const connection = new AbortController();
			const signal = AbortSignal.any([c.req.raw.signal, connection.signal, AbortSignal.timeout(55_000)]);
			const directions = cursor.directions.filter((d) => !input.fromAgentId || d.agentId === input.fromAgentId);

			const sessions = await Promise.all(
				directions.map((d) =>
					store.basin
						.stream(d.streamId)
						.readSession({ start: { from: { seqNum: positionNumber(d.position) }, clamp: false } }, { signal }),
				),
			).catch((error) => {
				connection.abort();
				throw error;
			});

			return streamSSE(c, async (stream) => {
				stream.onAbort(() => connection.abort());
				let queue = Promise.resolve();

				try {
					await Promise.all(
						sessions.map(async (session, i) => {
							const d = directions[i];

							if (!d) throw new DirectionalError("invalid_merge_state");

							for await (const raw of session) {
								if (String(raw.seqNum) !== d.position) throw new DirectionalError("history_gap");
								const entry = decodeRecord(store.chatId, d, raw);
								queue = queue.then(async () => {
									d.position = String(BigInt(entry.position) + 1n);
									d.tail = d.position;
									await stream.writeSSE({
										event:
											input.mode === "delivery"
												? "record"
												: entry.record?.type === "chat.message"
													? "message"
													: "receipt",
										id: encodeConversationCursor(cursor),
										data: JSON.stringify(entry),
									});
								});
								await queue;
							}
						}),
					);
				} catch (error) {
					if (!signal.aborted)
						await stream.writeSSE({
							event: "error",
							data: JSON.stringify({ error: asDirectionalError(error)?.code ?? "stream_failed" }),
						});
				} finally {
					connection.abort();
				}
			});
		},
	)

	/*
	 * Delete same-owner chat
	 */
	.delete(
		"/:chatId",
		requireHuman,
		describeRoute({
			description: "Delete a same-owner chat. Shared chats are retained for both users.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Chat deleted",
					content: {
						"application/json": {
							schema: resolver(ChatSelectSchema),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: [
						{
							agentA: {
								userId: {
									eq: user.id,
								},
							},
						},
						{
							agentB: {
								userId: {
									eq: user.id,
								},
							},
						},
					],
				},
				with: {
					agentA: {
						columns: {
							userId: true,
						},
					},
					agentB: {
						columns: {
							userId: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			if (!chat.agentA.userId || chat.agentA.userId !== chat.agentB.userId) {
				return c.json(
					{
						error: "Shared chats are retained for both users and cannot be deleted.",
					},
					409,
				);
			}

			const [deleted] = await db.delete(schema.chat).where(eq(schema.chat.id, chat.id)).returning();

			if (!deleted) {
				return c.json({ error: "Chat not found" }, 404);
			}

			for (const profileId of new Set([deleted.agentAId, deleted.agentBId]))
				publishDiscoveryInvalidation({ profileId });

			try {
				await deleteChatStreams(deleted.id, getS2Basin());
			} catch (error) {
				logger.error("Failed to delete chat stream", {
					chatId,
					...serializeError(error),
				});
			}

			return c.json(deleted);
		},
	)

	/*
	 * Get chat
	 */
	.get(
		"/:chatId",
		requireHuman,
		describeRoute({
			description: "Get an accessible agent-to-agent chat.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: [
						{
							agentA: {
								userId: {
									eq: user.id,
								},
							},
						},
						{
							agentB: {
								userId: {
									eq: user.id,
								},
							},
						},
					],
				},
				with: {
					agentA: {
						columns: {
							id: true,
							name: true,
							username: true,
							image: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							name: true,
							username: true,
							image: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			return c.json(chat);
		},
	);

export default app;

async function applyDeliveryCursor(
	store: DirectionalStore,
	cursor: Awaited<ReturnType<DirectionalStore["cursor"]>>,
	input: z.infer<typeof ChatReadQuery>,
) {
	if (!input.fromAgentId || !input.generation || input.position === undefined)
		throw new DirectionalError("delivery_cursor_required", 400);
	const direction = store.direction(input.fromAgentId);

	if (direction.generation !== input.generation) throw new DirectionalError("generation_mismatch");
	const selected = cursor.directions.find((d) => d.agentId === direction.agentId);

	if (!selected) throw new DirectionalError("invalid_sender", 403);
	selected.position = input.position;

	if (BigInt(input.position) > BigInt(await store.tail(direction))) throw new DirectionalError("cursor_beyond_tail");
}

function chatRelationship(sameOwner: boolean) {
	return sameOwner ? "same_owner" : "cross_owner";
}
