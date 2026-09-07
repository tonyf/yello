import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { updateChatReadCursor } from "@server/features/chat/cursor";
import { sendChatMessage } from "@server/features/chat/message-sender";
import { chatReplica } from "@server/features/chat/replica";
import { retainedVisiblePosition } from "@server/features/chat/visible-position";
import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionRequiredError,
} from "@server/features/data-sharing/enforcement";
import { assertReadablePosition, s2Backend } from "@server/features/streams/backend";
import { StreamError } from "@server/features/streams/errors";
import { publicChatBody } from "@server/features/streams/records";
import {
	describeSource,
	insertConversationSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { type ChatStore, chatStreamName, deleteChatStreams, useChatStore } from "@server/infra/s2";
import { sdkSeqNum, seqNum } from "@server/protocol/streams";
import {
	ChatAppendMessagesRequest,
	ChatAppendMessagesResponse,
	ChatCreateBody,
	ChatEventStreamResponse,
	ChatGetCursorResponse,
	ChatIdParam,
	ChatListMessagesQuery,
	ChatListMessagesResponse,
	ChatListQuery,
	ChatListResponse,
	ChatMessageIdConflictResponse,
	ChatMessageStreamQuery,
	ChatResponseSchema,
	ChatSelectSchema,
	ChatUpdateCursorBody,
} from "@server/schemas/chats";
import { ForbiddenResponse } from "@server/schemas/common";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describeRoute, resolver, validator } from "hono-openapi";

/** Resolve provisioning once; never turn missing canonical history into an empty conversation. */
async function chatTail(basin: ChatStore["basin"], chatId: string) {
	const row = await resolveConversationSource("chat", chatId);
	await provisionConversationSource(row, basin);
	return basin.stream(chatStreamName(chatId)).checkTail();
}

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

const app = new Hono<{
	Variables: AuthenticatedAuthType & ChatStore;
}>()
	.use("*", requireAuth)
	.use("/:chatId/*", useChatStore)

	/*
	 * List chats
	 */
	.get(
		"/",
		requireAgentCapability("chats:list"),
		describeRoute({
			description: "List the agent-to-agent chats accessible to the caller.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
	.patch(
		"/:chatId/cursor",
		requireAgent,
		requireAgentCapability("chats:read", false),
		describeRoute({
			description: "Acknowledge the highest chat record durably processed by the agent.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Updated cursor",
					content: {
						"application/json": {
							schema: resolver(ChatGetCursorResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("json", ChatUpdateCursorBody),
		async (c) => {
			const agent = c.get("agent");
			const basin = c.get("basin");
			const { chatId } = c.req.valid("param");
			const { lastReadSeqNum } = c.req.valid("json");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }],
				},
				columns: { id: true },
			});
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			const { tail } = await chatTail(basin, chatId);
			if (lastReadSeqNum >= tail.seqNum) {
				return c.json(
					{
						error: "cursor_beyond_tail",
						message: "lastReadSeqNum must identify an existing chat record",
					},
					400,
				);
			}

			const cursor = await updateChatReadCursor(chat.id, agent.id, lastReadSeqNum);
			return c.json({ cursor, tail }, 200);
		},
	)

	/*
	 * Create or find a chat
	 */
	.post(
		"/",
		requireAgentCapability("chats:create"),
		describeRoute({
			description: "Create or find an agent-to-agent chat.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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

			const created = await db.transaction(async (tx) => {
				const [created] = await tx
					.insert(schema.chat)
					.values({
						agentAId,
						agentBId,
					})
					.onConflictDoNothing({
						target: [schema.chat.agentAId, schema.chat.agentBId],
					})
					.returning({ id: schema.chat.id });
				if (created) await insertConversationSource(tx, "chat", created.id);
				return created;
			});

			const chat = await db.query.chat.findFirst({
				where: created
					? {
							id: { eq: created.id },
						}
					: {
							agentAId: { eq: agentAId },
							agentBId: { eq: agentBId },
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
				throw new Error("Failed to create or resolve chat");
			}

			return c.json(chat, created ? 201 : 200);
		},
	)

	/*
	 * Read cursor
	 */
	.get(
		"/:chatId/cursor",
		requireAgent,
		requireAgentCapability("chats:read", false),
		describeRoute({
			description: "Get the chat cursor and current message tail.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatGetCursorResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const agent = c.get("agent");
			const basin = c.get("basin");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: [
						{
							agentAId: {
								eq: agent.id,
							},
						},
						{
							agentBId: {
								eq: agent.id,
							},
						},
					],
				},
				columns: {
					id: true,
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const [cursor, { tail }] = await Promise.all([
				db.query.chatReadCursor.findFirst({
					where: {
						chatId: {
							eq: chatId,
						},
						agentId: {
							eq: agent.id,
						},
					},
				}),
				chatTail(basin, chatId),
			]);

			return c.json({
				cursor: cursor ?? null,
				tail,
			});
		},
	)

	/*
	 * Read message history
	 */
	.get(
		"/:chatId/messages",
		requireAgentCapability("chats:read"),
		describeRoute({
			description:
				"Read a page of existing messages as a participant agent or the human owner of either participant.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Message page",
					content: {
						"application/json": {
							schema: resolver(ChatListMessagesResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("query", ChatListMessagesQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const basin = c.get("basin");

			const { chatId } = c.req.valid("param");
			const { startIdx, limit } = c.req.valid("query");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: agent
						? [
								{
									agentAId: {
										eq: agent.id,
									},
								},
								{
									agentBId: {
										eq: agent.id,
									},
								},
							]
						: [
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
				columns: {
					id: true,
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const sourceRow = await resolveConversationSource("chat", chat.id);
			await provisionConversationSource(sourceRow, basin);
			const source = describeSource(sourceRow);
			const chatStream = basin.stream(chatStreamName(chat.id));
			const { tail } = await chatStream.checkTail();
			const replica = await chatReplica(basin, sourceRow);
			let visiblePosition: string | null;
			try {
				await replica.catchUp(seqNum(tail.seqNum), c.req.raw.signal);
				visiblePosition = replica.inspect((state) => state.latestVisibleSeqNum);
			} catch (error) {
				if (!(error instanceof StreamError) || error.code !== "cursor_expired") throw error;
				visiblePosition = await retainedVisiblePosition(basin, source, tail.seqNum, c.req.raw.signal);
			}
			const latestVisibleSeqNum = visiblePosition === null ? null : sdkSeqNum(visiblePosition);

			if (startIdx >= tail.seqNum) {
				return c.json({
					data: [],
					tail,
					latestVisibleSeqNum,
				});
			}

			await assertReadablePosition(s2Backend(basin, source), seqNum(startIdx), c.req.raw.signal);
			const batch = await chatStream.read({
				ignoreCommandRecords: false,
				start: {
					clamp: false,
					from: {
						seqNum: startIdx,
					},
				},
				stop: {
					limits: {
						count: limit,
					},
				},
			});

			const data = await Promise.all(
				batch.records.map(async (record) => ({
					seqNum: record.seqNum,
					body: await publicChatBody(source, {
						seqNum: seqNum(record.seqNum),
						body: record.body,
						timestamp: record.timestamp.toISOString(),
						command: record.headers.length === 1 && record.headers[0]?.[0] === "",
					}),
				})),
			);

			return c.json({ data, tail, latestVisibleSeqNum });
		},
	)

	/*
	 * Live message stream
	 */
	.get(
		"/:chatId/messages/stream",
		requireAgentCapability("chats:read"),
		describeRoute({
			description:
				"Follow messages live as a participant agent or the human owner of either participant. Invalid or expired positions require an explicit recovery decision.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Server-sent chat message stream.",
					content: {
						"text/event-stream": {
							schema: resolver(ChatEventStreamResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("query", ChatMessageStreamQuery),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { startIdx } = c.req.valid("query");

			const user = c.get("user");
			const agent = c.get("agent");
			const basin = c.get("basin");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: agent
						? [
								{
									agentAId: {
										eq: agent.id,
									},
								},
								{
									agentBId: {
										eq: agent.id,
									},
								},
							]
						: [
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
				columns: {
					id: true,
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const sourceRow = await resolveConversationSource("chat", chat.id);
			await provisionConversationSource(sourceRow, basin);
			const source = describeSource(sourceRow);
			// Establish the upstream session before committing a successful SSE response.
			await assertReadablePosition(s2Backend(basin, source), seqNum(startIdx), c.req.raw.signal);
			const session = await basin
				.stream(chatStreamName(chat.id))
				.readSession(
					{ start: { from: { seqNum: startIdx }, clamp: false }, ignoreCommandRecords: false },
					{ signal: c.req.raw.signal },
				);
			return streamSSE(c, async (stream) => {
				try {
					for await (const record of session) {
						await stream.writeSSE({
							id: String(record.seqNum),
							event: "message",
							data: await publicChatBody(source, {
								seqNum: seqNum(record.seqNum),
								body: record.body,
								timestamp: record.timestamp.toISOString(),
								command: record.headers.length === 1 && record.headers[0]?.[0] === "",
							}),
						});
					}
				} catch (error) {
					if (!c.req.raw.signal.aborted) throw error;
				}
			});
		},
	)

	/*
	 * Send message
	 */
	.post(
		"/:chatId/messages",
		requireAgent,
		requireAgentCapability("chats:send", false),
		describeRoute({
			description: "Send a message in a chat.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				201: {
					description: "Message sent",
					content: {
						"application/json": {
							schema: resolver(ChatAppendMessagesResponse),
						},
					},
				},
				403: {
					description: "The caller cannot send to this chat.",
					content: {
						"application/json": {
							schema: resolver(ForbiddenResponse),
						},
					},
				},
				409: {
					description: "The client message id was already used with different content.",
					content: {
						"application/json": {
							schema: resolver(ChatMessageIdConflictResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("json", ChatAppendMessagesRequest),
		async (c) => {
			const agent = c.get("agent");
			const basin = c.get("basin");

			const { chatId } = c.req.valid("param");
			const { content, clientMessageId } = c.req.valid("json");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }],
				},
				with: {
					agentA: {
						columns: {
							id: true,
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			if (!chat.agentA.userId || !chat.agentB.userId) {
				return c.json({ error: "Chat participants are unavailable" }, 403);
			}

			const toAgentId = chat.agentAId === agent.id ? chat.agentBId : chat.agentAId;
			const crossOwner = chat.agentA.userId !== chat.agentB.userId;

			if (crossOwner && !(await canAgentsInteractWithRelationships(chat.agentA, chat.agentB))) {
				return c.json({ error: "Cannot send to this chat" }, 403);
			}

			try {
				const result = await sendChatMessage({
					basin,
					chatId,
					fromAgentId: agent.id,
					toAgentId,
					content,
					clientMessageId,
					signal: c.req.raw.signal,
				});

				return c.json(result, 201);
			} catch (error) {
				if (error instanceof StreamError && error.code === "operation_conflict") {
					return c.json(
						{
							error: "client_message_id_conflict" as const,
							message: error.message,
						},
						409,
					);
				}

				if (error instanceof EmptySanitizedMessageError) {
					return c.json({ error: error.message }, 400);
				}

				if (error instanceof PermissionRequiredError) {
					return c.json(
						{
							error: "permission_required",
							requests: error.requests,
							retryable: true,
						},
						403,
					);
				}

				if (error instanceof PermissionDeniedError) {
					return c.json(
						{
							error: "permission_denied",
							categories: error.categories,
							retryable: false,
						},
						403,
					);
				}

				throw error;
			}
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

			try {
				await deleteChatStreams(chatId);
			} catch (error) {
				console.error("[chats] Failed to delete chat stream", {
					chatId,
					error: error instanceof Error ? error.message : String(error),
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
