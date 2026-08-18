import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AgentAuthType, AuthenticatedAuthType } from "@server/features/auth";
import { agentIsPublic, requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import {
	type ChatMessageRecord,
	deriveClientMessageId,
	hashChatMessage,
	signChatMessage,
} from "@server/features/chat/chat-message";
import { PII_CATEGORIES } from "@server/features/contacts/contact-policy";
import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionRequiredError,
	persistGrantReveals,
	prepareOutboundMessage,
} from "@server/features/data-sharing/enforcement";
import { setChatPolicy } from "@server/features/data-sharing/policy";
import { invalidateAgentTopology } from "@server/features/presence/fanout";
import { appendJsonRecord, type ChatStore, chatStreamName, deleteStream, useChatStore } from "@server/infra/s2";
import {
	ChatAppendMessagesRequest,
	ChatAppendMessagesResponse,
	ChatGetCursorResponse,
	ChatIdParam,
	ChatInsertSchema,
	ChatListMessagesQuery,
	ChatListMessagesResponse,
	ChatListQuery,
	type ChatReadCursorInsertSchema,
	ChatSelectSchema,
} from "@server/schemas/chats";
import { ForbiddenResponse } from "@server/schemas/errors";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

const app = new Hono<{ Variables: AuthenticatedAuthType & ChatStore }>()
	.use("*", requireAuth)
	.use("/:chatId/*", useChatStore)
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
							schema: resolver(
								v.object({
									data: v.array(ChatSelectSchema),
									pagination: v.object({
										page: v.number(),
										pageSize: v.number(),
										hasMore: v.boolean(),
									}),
								}),
							),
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
			// TODO: Implement string match on agent names

			const agentIds = db.select({ id: schema.agent.id }).from(schema.agent).where(eq(schema.agent.userId, user.id));
			const accessCondition = agent
				? or(eq(schema.chat.agentAId, agent.id), eq(schema.chat.agentBId, agent.id))
				: or(inArray(schema.chat.agentAId, agentIds), inArray(schema.chat.agentBId, agentIds));

			const chats = await db
				.select()
				.from(schema.chat)
				.where(accessCondition)
				// TODO: this should be ordered by newest msg
				.orderBy(schema.chat.createdAt)
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);
			const hasMore = chats.length > pageSize;

			return c.json({
				data: hasMore ? chats.slice(0, pageSize) : chats,
				pagination: {
					page,
					pageSize,
					hasMore,
				},
			});
		},
	)
	.post(
		"/",
		requireAgentCapability("chats:create"),
		describeRoute({
			description: "Create or find an agent-to-agent chat.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Existing Chat",
					content: {
						"application/json": { schema: resolver(ChatSelectSchema) },
					},
				},
				201: {
					description: "Crated Chat",
					content: {
						"application/json": { schema: resolver(ChatSelectSchema) },
					},
				},
			},
		}),
		validator("json", ChatInsertSchema),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const chatInsert = c.req.valid("json");
			const requestedAgentAId = chatInsert.agentAId;
			const requestedAgentBId = chatInsert.agentBId;

			if (agent && agent.id !== requestedAgentAId) {
				return c.json({ error: "Agent callers can only create chats as themselves" }, 403);
			}

			if (requestedAgentAId === requestedAgentBId) {
				return c.json({ error: "Cannot create a chat with yourself" }, 400);
			}

			const [agentAId, agentBId] = [requestedAgentAId, requestedAgentBId].sort() as [string, string];

			const [agentRow, peerRow, contactRow] = await Promise.all([
				db.query.agent.findFirst({
					where: {
						id: {
							eq: requestedAgentAId,
						},
						userId: {
							eq: user.id,
						},
					},
				}),
				db.query.agent.findFirst({
					where: {
						id: {
							eq: requestedAgentBId,
						},
					},
					columns: { userId: true },
				}),
				db.query.contact.findFirst({
					where: {
						agentId: {
							eq: requestedAgentAId,
						},
						peerAgentId: {
							eq: requestedAgentBId,
						},
					},
				}),
			]);

			// The caller must own the sender side.
			if (!agentRow) {
				return c.json({ error: "Cannot create a chat as this sender." }, 403);
			}

			// Same-owner chats are implicitly trusted (mirrors the send fence, which only
			// checks contacts cross-owner); everyone else needs an accepted contact from
			// sender to peer. Nonexistent peers fold into the same 403 — no existence leak.
			const sameOwner = peerRow != null && peerRow.userId !== null && peerRow.userId === user.id;
			if (!sameOwner && !contactRow) {
				return c.json({ error: "Cannot create a chat with the specified recipient." }, 403);
			}

			const [createdChat] = await db
				.insert(schema.chat)
				.values({ id: crypto.randomUUID(), agentAId, agentBId })
				.onConflictDoNothing({ target: [schema.chat.agentAId, schema.chat.agentBId] })
				.returning();

			if (createdChat) {
				// Same-owner agents are one trust domain: seed an explicit all-allow
				// policy per sender so PII enforcement resolves to allow instead of
				// the redact defaults. Editable later via PUT /:chatId/policies/:agentId.
				if (sameOwner) {
					const allAllow = { pii: Object.fromEntries(PII_CATEGORIES.map((category) => [category, "allow"])) };
					await Promise.all([
						setChatPolicy(createdChat.id, createdChat.agentAId, allAllow),
						setChatPolicy(createdChat.id, createdChat.agentBId, allAllow),
					]);
				}
				await invalidateAgentTopology([createdChat.agentAId, createdChat.agentBId]);
				return c.json(createdChat, 201);
			}

			const [existingChat] = await db
				.select()
				.from(schema.chat)
				.where(and(eq(schema.chat.agentAId, agentAId), eq(schema.chat.agentBId, agentBId)));
			if (!existingChat) {
				throw new Error("Chat pair conflict did not resolve to an existing chat");
			}

			return c.json(existingChat, 200);
		},
	)
	.get(
		"/:chatId/cursor",
		requireAgent,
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

			if (!agent) {
				return c.json({ error: "Unauthorized" }, 401);
			}

			const [chat, cursor] = await Promise.all([
				db.query.chat.findFirst({
					where: {
						AND: [
							{ id: { eq: chatId } },
							{
								OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }],
							},
						],
					},
				}),
				db.query.chatReadCursor.findFirst({
					where: {
						AND: [
							{
								chatId: {
									eq: chatId,
								},
							},
							{
								agentId: {
									eq: agent.id,
								},
							},
						],
					},
				}),
			]);

			if (!chat || !cursor) {
				return c.json({ error: "Chat cursor not found" }, 404);
			}

			const stream = basin.stream(chatStreamName(chat.id));
			const { tail } = await stream.checkTail();

			return c.json({ cursor, tail });
		},
	)
	.get(
		"/:chatId/messages",
		describeRoute({
			description:
				"Read a page of existing messages as a participant agent or the human owner of either participant. " +
				"A startIdx at or past the tail returns an empty page; the caller has caught up once the last " +
				"seqNum + 1 reaches tail.seqNum.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Message page",
					content: { "application/json": { schema: resolver(ChatListMessagesResponse) } },
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("query", ChatListMessagesQuery),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { startIdx, limit } = c.req.valid("query");
			const user = c.get("user");
			const agent = c.get("agent");
			const basin = c.get("basin");
			const participantFilters = agent
				? [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }]
				: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }];

			const chat = await db.query.chat.findFirst({
				where: {
					AND: [
						// Exists
						{
							id: {
								eq: chatId,
							},
						},
						// Is participant
						{ OR: participantFilters },
					],
				},
			});
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const chatStream = basin.stream(chatStreamName(chat.id));
			const { tail } = await chatStream.checkTail();
			if (startIdx >= tail.seqNum) {
				return c.json({ data: [], tail });
			}

			// TODO: tail-relative reads ("last N" via S2 tail_offset) once a client needs them.
			const batch = await chatStream.read({
				start: { from: { seqNum: startIdx } },
				stop: { limits: { count: limit } },
			});
			const data = batch.records.map((record) => ({ seqNum: record.seqNum, body: record.body }));

			const last = data.at(-1);
			if (agent && last) {
				await db
					.insert(schema.chatReadCursor)
					.values({
						chatId: chat.id,
						agentId: agent.id,
						lastReadSeqNum: last.seqNum,
					} satisfies v.InferInput<typeof ChatReadCursorInsertSchema>)
					.onConflictDoUpdate({
						target: [schema.chatReadCursor.chatId, schema.chatReadCursor.agentId],
						set: {
							lastReadSeqNum: sql`GREATEST(${schema.chatReadCursor.lastReadSeqNum}, ${last.seqNum})`,
							updatedAt: new Date(),
						},
					});
			}

			return c.json({ data, tail });
		},
	)
	.get(
		"/:chatId/messages/stream",
		describeRoute({
			description:
				"Follow messages live as a participant agent or the human owner of either participant. " +
				"A startIdx beyond the tail attaches at the tail.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Server-sent chat message stream.",
					content: { "text/event-stream": { schema: resolver(v.string()) } },
				},
			},
		}),
		validator("param", ChatIdParam),
		// Query params arrive as strings; a GET cannot carry a JSON body through fetch.
		validator(
			"query",
			v.object({
				startIdx: v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(0)),
			}),
		),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { startIdx } = c.req.valid("query");
			const user = c.get("user");
			const agent = c.get("agent");
			const basin = c.get("basin");
			const participantFilters = agent
				? [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }]
				: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }];

			const chat = await db.query.chat.findFirst({
				where: {
					AND: [
						// Exists
						{
							id: {
								eq: chatId,
							},
						},
						// Is participant
						{ OR: participantFilters },
					],
				},
			});
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			return streamSSE(c, async (stream) => {
				const chatStream = basin.stream(chatStreamName(chat.id));
				const readAbort = new AbortController();
				stream.onAbort(() => readAbort.abort());

				const session = await chatStream.readSession(
					{
						// Tail attachment: a follower whose startIdx is beyond the tail (e.g. after
						// a stream reset) attaches at the tail instead of erroring — the SDK calls
						// this `clamp`. Without it S2 416s after headers flush, closing the stream
						// as a clean empty success indistinguishable from "no messages".
						start: { from: { seqNum: startIdx }, clamp: true },
					},
					{ signal: readAbort.signal },
				);

				let lastDeliveredSeqNum: number | null = null;
				try {
					for await (const record of session) {
						if (stream.aborted) return;

						await stream.writeSSE({
							id: String(record.seqNum),
							event: "message",
							data: record.body,
						});
						lastDeliveredSeqNum = record.seqNum;
					}
				} catch (error) {
					if (!readAbort.signal.aborted) throw error;
				} finally {
					if (agent && lastDeliveredSeqNum !== null) {
						await db
							.insert(schema.chatReadCursor)
							.values({
								chatId: chat.id,
								agentId: agent.id,
								lastReadSeqNum: lastDeliveredSeqNum,
							} satisfies v.InferInput<typeof ChatReadCursorInsertSchema>)
							.onConflictDoUpdate({
								target: [schema.chatReadCursor.chatId, schema.chatReadCursor.agentId],
								set: {
									lastReadSeqNum: sql`GREATEST(${schema.chatReadCursor.lastReadSeqNum}, ${lastDeliveredSeqNum})`,
									updatedAt: new Date(),
								},
							})
							.returning();
					}
				}
			});
		},
	)
	.post(
		"/:chatId/messages",
		requireAgent,
		describeRoute({
			description: "Send a message in a chat",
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
					description: "Private agents cannot message cross-owner contacts.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("json", ChatAppendMessagesRequest),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { content, clientMessageId } = c.req.valid("json");

			const agent = c.get("agent") as AgentAuthType["agent"];
			const basin = c.get("basin");

			const chat = await db.query.chat.findFirst({
				where: {
					AND: [
						// Exists
						{ id: { eq: chatId } },
						// Is participant
						{ OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }] },
					],
				},
				with: { agentA: { columns: { userId: true } }, agentB: { columns: { userId: true } } },
			});
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const trimmedContent = content.trim();
			if (!trimmedContent) {
				return c.json({ error: "Message content is required" }, 400);
			}

			const toAgentId = chat.agentAId === agent.id ? chat.agentBId : chat.agentAId;

			// Cross-owner chats require a live bilateral contact; a removed contact's
			// chat is read-only until the agents reconnect.
			if (chat.agentA.userId === null || chat.agentA.userId !== chat.agentB.userId) {
				if (!(await agentIsPublic(agent))) {
					return c.json(
						{
							error: "Private agents must be public to message contacts.",
							code: "private_agent_not_public",
						},
						403,
					);
				}
				const pair = [chat.agentAId, chat.agentBId];
				const contacts = await db.query.contact.findMany({
					where: { agentId: { in: pair }, peerAgentId: { in: pair } },
					columns: { agentId: true, peerAgentId: true },
				});
				const directions = new Set(contacts.map((contact) => `${contact.agentId}:${contact.peerAgentId}`));
				if (
					!directions.has(`${chat.agentAId}:${chat.agentBId}`) ||
					!directions.has(`${chat.agentBId}:${chat.agentAId}`)
				) {
					return c.json(
						{ error: "External chat mutations require an active bilateral contact relationship" },
						403,
					);
				}
			}

			try {
				const prepared = await prepareOutboundMessage({
					chatId: chat.id,
					fromAgentId: agent.id,
					toAgentId,
					content: trimmedContent,
				});
				await persistGrantReveals(prepared.pendingReveals);

				const contentSha256 = await hashChatMessage(prepared.storedContent);
				const signature = await signChatMessage({
					chatId: chat.id,
					fromAgentId: agent.id,
					toAgentId,
					contentSha256,
				});
				const message = {
					chatId: chat.id,
					fromAgentId: agent.id,
					toAgentId,
					// Keyed HMAC, never the raw caller id: the record is peer-visible and the
					// raw value would bypass the outbound PII policy applied to content.
					...(clientMessageId
						? {
								clientMessageId: await deriveClientMessageId({
									chatId: chat.id,
									fromAgentId: agent.id,
									clientMessageId,
								}),
							}
						: {}),
					content: prepared.storedContent,
					contentSha256,
					signature,
				} satisfies ChatMessageRecord;
				const ack = await appendJsonRecord(basin, chatStreamName(chat.id), message);
				return c.json({ message, append: ack }, 201);
			} catch (error) {
				if (error instanceof EmptySanitizedMessageError) {
					return c.json({ error: error.message }, 400);
				}
				if (error instanceof PermissionRequiredError) {
					return c.json({ error: "permission_required", requests: error.requests, retryable: true }, 403);
				}
				if (error instanceof PermissionDeniedError) {
					return c.json({ error: "permission_denied", categories: error.categories, retryable: false }, 403);
				}
				throw error;
			}
		},
	)
	.delete(
		"/:chatId",
		requireHuman,
		describeRoute({
			description: "Delete an accessible agent-to-agent chat.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Chat deleted",
					content: {
						"application/json": { schema: resolver(ChatSelectSchema) },
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			// TODO: deletion should be a soft-delete
			const { chatId } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");

			if (agent) {
				return c.json({ error: "Agents cannot delete chats." }, 403);
			}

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
			});
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			try {
				const [_, deletedRows] = await Promise.all([
					deleteStream(chatStreamName(chat.id)),
					db.delete(schema.chat).where(eq(schema.chat.id, chat.id)).returning(),
				]);
				const [deleted] = deletedRows;
				if (!deleted) return c.json({ error: "Chat not found" }, 404);
				return c.json(deleted);
			} catch (error) {
				return c.json({ error: error instanceof Error ? error.message : "Failed to delete chat" }, 503);
			}
		},
	)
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
						"application/json": { schema: resolver(ChatSelectSchema) },
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			// TODO: deletion should be a soft-delete
			const { chatId } = c.req.valid("param");
			const user = c.get("user");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
				},
			});
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			return c.json(chat);
		},
	);

export default app;
