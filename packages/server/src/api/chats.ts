import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import {
	type ChatMessageRecord,
	deriveClientMessageId,
	hashChatMessage,
	signChatMessage,
} from "@server/features/chat/chat-message";
import { updateChatReadCursor } from "@server/features/chat/cursor";
import { usersAreConnected } from "@server/features/connections/access";
import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionRequiredError,
	prepareOutboundMessage,
} from "@server/features/data-sharing/enforcement";
import { markGrantRevealsDelivered, persistGrantReveals } from "@server/features/data-sharing/grant-reveals";
import { appendJsonRecord, type ChatStore, chatStreamName, checkTailOrEmpty, useChatStore } from "@server/infra/s2";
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
	ChatMessageStreamQuery,
	ChatResponseSchema,
	ChatSelectSchema,
} from "@server/schemas/chats";
import { ForbiddenResponse } from "@server/schemas/common";
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describeRoute, resolver, validator } from "hono-openapi";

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
			const { page, pageSize } = c.req.valid("query");

			const rows = await db.query.chat.findMany({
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
				where: agent
					? {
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
						}
					: {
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
					id: schema.agent.id,
					userId: schema.agent.userId,
					isPublic: schema.agent.isPublic,
				})
				.from(schema.agent)
				.where(
					and(
						inArray(schema.agent.id, [fromAgentId, toAgentId]),
						eq(schema.agent.status, "active"),
						or(
							ne(schema.agent.kind, "ephemeral"),
							isNull(schema.agent.expiresAt),
							gt(schema.agent.expiresAt, sql`now()`),
						),
					),
				);

			const fromAgent = agents.find((agent) => agent.id === fromAgentId);
			const toAgent = agents.find((agent) => agent.id === toAgentId);

			// Sender must exist, be active, and belong to the caller.
			// Recipient must exist and be active.
			if (!fromAgent || !toAgent || fromAgent.userId !== user.id || !toAgent.userId) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const sameOwner = fromAgent.userId === toAgent.userId;

			if (
				!sameOwner &&
				(!fromAgent.isPublic || !toAgent.isPublic || !(await usersAreConnected(fromAgent.userId, toAgent.userId)))
			) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const [agentAId, agentBId] = fromAgentId < toAgentId ? [fromAgentId, toAgentId] : [toAgentId, fromAgentId];

			const [created] = await db
				.insert(schema.chat)
				.values({
					agentAId,
					agentBId,
				})
				.onConflictDoNothing({
					target: [schema.chat.agentAId, schema.chat.agentBId],
				})
				.returning({ id: schema.chat.id });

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
			const agent = c.get("agent")!;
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
				checkTailOrEmpty(basin, chatStreamName(chatId)),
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

			const chatStream = basin.stream(chatStreamName(chat.id));
			const { tail } = await checkTailOrEmpty(basin, chatStreamName(chat.id));

			if (startIdx >= tail.seqNum) {
				return c.json({
					data: [],
					tail,
				});
			}

			const batch = await chatStream.read({
				start: {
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

			const data = batch.records.map((record) => ({
				seqNum: record.seqNum,
				body: record.body,
			}));

			const last = data.at(-1);
			if (agent && last) {
				await updateChatReadCursor(chat.id, agent.id, last.seqNum);
			}

			return c.json({ data, tail });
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
				"Follow messages live as a participant agent or the human owner of either participant. A startIdx beyond the tail attaches at the tail.",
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

			return streamSSE(c, async (stream) => {
				const chatStream = basin.stream(chatStreamName(chat.id));
				let lastReadSeqNum: number | null = null;

				try {
					const session = await chatStream.readSession(
						{
							start: {
								from: { seqNum: startIdx },
								clamp: true,
							},
						},
						{
							signal: c.req.raw.signal,
						},
					);

					for await (const record of session) {
						await stream.writeSSE({
							id: String(record.seqNum),
							event: "message",
							data: record.body,
						});

						lastReadSeqNum = record.seqNum;
					}
				} finally {
					if (agent && lastReadSeqNum !== null) {
						await updateChatReadCursor(chat.id, agent.id, lastReadSeqNum);
					}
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
			},
		}),
		validator("param", ChatIdParam),
		validator("json", ChatAppendMessagesRequest),
		async (c) => {
			const agent = c.get("agent")!;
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
							userId: true,
							isPublic: true,
						},
					},
					agentB: {
						columns: {
							userId: true,
							isPublic: true,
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

			if (
				crossOwner &&
				(!chat.agentA.isPublic ||
					!chat.agentB.isPublic ||
					!(await usersAreConnected(chat.agentA.userId, chat.agentB.userId)))
			) {
				return c.json({ error: "Cannot send to this chat" }, 403);
			}

			try {
				const prepared = await prepareOutboundMessage({
					chatId,
					fromAgentId: agent.id,
					toAgentId,
					content,
				});

				/*
				 * The reveal must exist before a message containing its
				 * [[pii:grantId]] token becomes visible in S2.
				 */
				await persistGrantReveals(prepared.pendingReveals);

				const derivedClientMessageId = await deriveClientMessageId({
					chatId,
					fromAgentId: agent.id,
					clientMessageId,
				});

				const contentSha256 = await hashChatMessage(prepared.storedContent);

				const message = {
					chatId,
					fromAgentId: agent.id,
					toAgentId,
					clientMessageId: derivedClientMessageId,
					content: prepared.storedContent,
					contentSha256,
					signature: await signChatMessage({
						chatId,
						fromAgentId: agent.id,
						toAgentId,
						contentSha256,
					}),
				} satisfies ChatMessageRecord;
				const append = await appendJsonRecord(basin, chatStreamName(chatId), message);

				/*
				 * Only publish reveals after S2 confirms the message append.
				 */
				await markGrantRevealsDelivered(prepared.pendingRevealDeliveries);

				return c.json(
					{
						message,
						append,
					},
					201,
				);
			} catch (error) {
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

			const deleted = await db.transaction(async (tx) => {
				const [row] = await tx.delete(schema.chat).where(eq(schema.chat.id, chat.id)).returning();

				if (!row) {
					return null;
				}

				await tx
					.insert(schema.externalSyncJob)
					.values({
						id: crypto.randomUUID(),
						kind: "s2_chat_stream_delete",
						subjectId: chat.id,
					})
					.onConflictDoUpdate({
						target: [schema.externalSyncJob.kind, schema.externalSyncJob.subjectId],
						set: {
							version: sql`
											${schema.externalSyncJob.version} + 1
										`,
							status: "pending",
							availableAt: new Date(),
							updatedAt: new Date(),
							claimToken: null,
							claimedAt: null,
							claimExpiresAt: null,
						},
					});

				return row;
			});

			if (!deleted) {
				return c.json({ error: "Chat not found" }, 404);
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
