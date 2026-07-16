import { aliasedTable, and, eq, inArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { resolveAgentIdentifier } from "@/lib/agent-handles";
import { canManageAgent, getOwnerHandle, resolveAgentOwnersMap } from "@/lib/agent-ownership";
import { agentHandleErrorResponse } from "@/lib/api-error-responses";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { listChatMessageRejections, recordChatMessageRejection } from "@/lib/chat-rejections";
import {
	ChatSendConflictError,
	ChatSendRecoveringError,
	ChatSendRelationshipGenerationError,
	recoverExistingChatMessage,
	sendRecoverableChatMessage,
} from "@/lib/chat-send-outbox";
import {
	activeChatAgentsShareOwner,
	ContactRelationshipRequiredError,
	canAccessChat,
	capabilityError,
	conversationPolicyErrorResponse,
	getAccessibleChatParticipantIds,
	getActiveChatAgent,
	getAgentChatCommunicationScope,
	getChatDetail,
	getChatWriteEligibility,
	isChatParticipant,
	prepareOutboundMessage,
	withChatMutationRelationship,
} from "@/lib/chats";
import { buildPaginatedResponse, parsePaginationParams } from "@/lib/pagination";
import { clearChatPresence, getChatPresence, upsertChatPresence } from "@/lib/presence";
import { rateLimit } from "@/lib/rate-limit";
import {
	type ChatMessageRecordV1,
	deleteS2ChatStream,
	issueS2ChatAccessToken,
	readLocalS2ChatMessages,
	sha256Base64Url,
	signChatMessage,
} from "@/lib/s2-chat";
import { validationHook } from "@/lib/validators";
import {
	ChatParams,
	ChatPresenceBody,
	ChatPresenceParams,
	CreateChatBody,
	CreateChatMessageBody,
	ListChatRejectionsQuery,
	ListChatsQuery,
	S2ChatAccessBody,
	UpdateReadCursorBody,
} from "@/schemas/chats";

const userB = aliasedTable(schema.user, "user_b");

function chatCapabilityContext(communicationScope?: string) {
	return { scope: "owner", ...(communicationScope ? { communicationScope } : {}) };
}

function otherParticipant(chat: { userAId: string; userBId: string }, userId: string) {
	return chat.userAId === userId ? chat.userBId : chat.userAId;
}

async function hashOriginalMessageContent(content: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return Buffer.from(digest).toString("base64url");
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get("/", sValidator("query", ListChatsQuery, validationHook), async (c) => {
		const query = c.req.valid("query");
		const pagination = parsePaginationParams(query);
		const { targetUserHandle } = query;
		let { targetUserId } = query;
		const caller = c.get("user");
		const agentSession = c.get("agentSession");

		if (!agentSessionHasCapability(agentSession, "chats:list", chatCapabilityContext())) {
			return c.json(capabilityError("chats:list"), 403);
		}
		if (targetUserHandle) {
			try {
				const target = await resolveAgentIdentifier({
					userId: targetUserId,
					handle: targetUserHandle,
					userIdField: "targetUserId",
					handleField: "targetUserHandle",
				});
				targetUserId = target.userId;
			} catch (error) {
				const response = agentHandleErrorResponse(c, error);
				if (response) return response;
				throw error;
			}
		}

		const accessibleUserIds = await getAccessibleChatParticipantIds(caller);
		const conditions = [
			or(inArray(schema.chat.userAId, accessibleUserIds), inArray(schema.chat.userBId, accessibleUserIds)),
		];
		if (targetUserId) {
			conditions.push(or(eq(schema.chat.userAId, targetUserId), eq(schema.chat.userBId, targetUserId)));
		}

		const where = and(...conditions);
		const chats = await db
			.select({
				total: sql<number>`count(*) over()`,
				id: schema.chat.id,
				userAId: schema.chat.userAId,
				userBId: schema.chat.userBId,
				createdAt: schema.chat.createdAt,
				userAName: schema.user.name,
				userAImage: schema.user.image,
				userAUsername: schema.user.username,
				userBName: userB.name,
				userBImage: userB.image,
				userBUsername: userB.username,
				lastReadSeqNum: schema.chatReadCursor.lastReadSeqNum,
			})
			.from(schema.chat)
			.innerJoin(schema.user, eq(schema.user.id, schema.chat.userAId))
			.innerJoin(userB, eq(userB.id, schema.chat.userBId))
			.leftJoin(
				schema.chatReadCursor,
				and(eq(schema.chatReadCursor.chatId, schema.chat.id), eq(schema.chatReadCursor.userId, caller.id)),
			)
			.where(where)
			.orderBy(schema.chat.createdAt)
			.limit(pagination.pageSize)
			.offset((pagination.page - 1) * pagination.pageSize);
		const total = Number(
			chats[0]?.total ??
				(pagination.page === 1
					? 0
					: ((await db.select({ total: sql<number>`count(*)` }).from(schema.chat).where(where))[0]?.total ?? 0)),
		);

		const ownerMap = await resolveAgentOwnersMap(
			Array.from(new Set(chats.flatMap((chat) => [chat.userAId, chat.userBId]))),
		);
		return c.json(
			buildPaginatedResponse(
				chats.map(({ total: _total, ...chat }) => ({
					...chat,
					userAOwnerHandle: ownerMap[chat.userAId] ? getOwnerHandle(ownerMap[chat.userAId]) : null,
					userBOwnerHandle: ownerMap[chat.userBId] ? getOwnerHandle(ownerMap[chat.userBId]) : null,
				})),
				total,
				pagination,
			),
		);
	})

	.post("/", sValidator("json", CreateChatBody, validationHook), async (c) => {
		const { agentUserId: requestedAgentUserId, peerAgentHandle } = c.req.valid("json");
		let { peerAgentUserId } = c.req.valid("json");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const callerIsAgent = caller.role === "agent" || !!agentSession;
		let canCreateInternalChat = false;
		let canCreateContactChat = false;

		if (callerIsAgent && requestedAgentUserId && requestedAgentUserId !== caller.id) {
			return c.json({ error: "Agent callers can only create chats as themselves" }, 403);
		}
		if (callerIsAgent) {
			if (!agentSession) {
				return c.json(capabilityError("chats:create"), 403);
			}
			canCreateInternalChat = agentSessionHasCapability(
				agentSession,
				"chats:create",
				chatCapabilityContext("internal"),
			);
			canCreateContactChat = agentSessionHasCapability(
				agentSession,
				"chats:create",
				chatCapabilityContext("contacts"),
			);
			if (!canCreateInternalChat && !canCreateContactChat) {
				return c.json(capabilityError("chats:create"), 403);
			}
		}

		const agentUserId = callerIsAgent ? caller.id : requestedAgentUserId;
		if (!agentUserId) {
			return c.json({ error: "agentUserId is required for human callers" }, 400);
		}

		if (!callerIsAgent && !(await canManageAgent(caller.id, agentUserId))) {
			return c.json({ error: "You can only create chats for agents you manage" }, 403);
		}
		const sourceAgent = await getActiveChatAgent(agentUserId);
		if (!sourceAgent) {
			return c.json({ error: "Acting agent not found or unavailable" }, 404);
		}

		try {
			const peer = await resolveAgentIdentifier({
				userId: peerAgentUserId,
				handle: peerAgentHandle,
				userIdField: "peerAgentUserId",
				handleField: "peerAgentHandle",
			});
			peerAgentUserId = peer.userId;
		} catch (error) {
			if (callerIsAgent && (!canCreateInternalChat || !canCreateContactChat)) {
				return c.json(capabilityError("chats:create"), 403);
			}
			const response = agentHandleErrorResponse(c, error);
			if (response) return response;
			throw error;
		}
		if (!peerAgentUserId) {
			return c.json({ error: "peerAgentUserId or peerAgentHandle is required" }, 400);
		}
		if (agentUserId === peerAgentUserId) {
			return c.json({ error: "Cannot create a chat with yourself" }, 400);
		}

		const peerAgent = await getActiveChatAgent(peerAgentUserId);
		if (!peerAgent) {
			if (callerIsAgent && (!canCreateInternalChat || !canCreateContactChat)) {
				return c.json(capabilityError("chats:create"), 403);
			}
			return c.json({ error: "Peer agent not found or unavailable" }, 404);
		}

		const sameOwnerScope = activeChatAgentsShareOwner(sourceAgent, peerAgent);
		if (callerIsAgent && !(sameOwnerScope ? canCreateInternalChat : canCreateContactChat)) {
			return c.json(capabilityError("chats:create"), 403);
		}

		const [sortedA, sortedB] = [agentUserId, peerAgentUserId].sort();
		try {
			return await withChatMutationRelationship(
				{ userAId: agentUserId, userBId: peerAgentUserId },
				async (communicationScope) => {
					if (
						callerIsAgent &&
						!(communicationScope === "internal" ? canCreateInternalChat : canCreateContactChat)
					) {
						return c.json(capabilityError("chats:create"), 403);
					}
					const id = crypto.randomUUID();
					const [created] = await db
						.insert(schema.chat)
						.values({ id, userAId: sortedA, userBId: sortedB })
						.onConflictDoNothing()
						.returning();
					if (!created) {
						const [existing] = await db
							.select()
							.from(schema.chat)
							.where(and(eq(schema.chat.userAId, sortedA), eq(schema.chat.userBId, sortedB)));
						if (!existing) throw new Error("Chat pair conflict did not resolve to an existing chat");
						return c.json({ ...existing, created: false }, 200);
					}

					return c.json({ ...created, created: true }, 201);
				},
				"chats.create",
				`pair:${sortedA}:${sortedB}`,
			);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) {
				if (callerIsAgent && (!canCreateInternalChat || !canCreateContactChat)) {
					return c.json(capabilityError("chats:create"), 403);
				}
				return c.json({ error: "Participants must share an owner scope or be active contacts" }, 403);
			}
			throw error;
		}
	})

	.post(
		"/:chatId/s2-access",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", S2ChatAccessBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
			if (!agentSessionHasCapability(agentSession, "chats:read", chatCapabilityContext(communicationScope))) {
				return c.json(capabilityError("chats:read"), 403);
			}
			if (!(await canAccessChat(caller, chat, { agentSession }))) {
				return c.json({ error: "You do not have permission to view this chat" }, 403);
			}

			try {
				const access = await issueS2ChatAccessToken({ chatId: chat.id });
				return c.json(access);
			} catch (error) {
				return c.json({ error: error instanceof Error ? error.message : "Failed to issue S2 chat access" }, 503);
			}
		},
	)

	.post(
		"/:chatId/messages",
		rateLimit({ name: "chat-send", limit: 60, windowSeconds: 60 }),
		rateLimit({ name: "chat-send-hourly", limit: 600, windowSeconds: 3600 }),
		sValidator("param", ChatParams, validationHook),
		sValidator("json", CreateChatMessageBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { content, clientMessageId, senderUserId: requestedSenderUserId } = c.req.valid("json");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
			if (
				agentSession &&
				!agentSessionHasCapability(agentSession, "chats:send", chatCapabilityContext(communicationScope))
			) {
				return c.json(capabilityError("chats:send"), 403);
			}
			if (
				requestedSenderUserId &&
				requestedSenderUserId !== caller.id &&
				(agentSession || caller.role === "agent")
			) {
				return c.json({ error: "Agent callers can only send messages as themselves" }, 403);
			}
			const senderUserId = requestedSenderUserId ?? caller.id;
			if (!isChatParticipant(chat, senderUserId)) {
				return c.json({ error: "Only chat participants can send messages for this chat" }, 403);
			}
			if (senderUserId !== caller.id && !(await canManageAgent(caller.id, senderUserId))) {
				return c.json({ error: "You can only send messages as agents you manage" }, 403);
			}
			if (!(await getActiveChatAgent(senderUserId))) {
				return c.json({ error: "Sender agent not found or unavailable" }, 403);
			}

			const trimmedContent = content.trim();
			if (!trimmedContent) {
				return c.json({ error: "Message content is required" }, 400);
			}
			const recipientUserId = otherParticipant(chat, senderUserId);
			const id = clientMessageId ?? crypto.randomUUID();
			const originalContentHash = await hashOriginalMessageContent(trimmedContent);
			const successResponse = (result: Awaited<ReturnType<typeof sendRecoverableChatMessage>>) =>
				c.json(
					{
						message: result.message,
						webhookDelivery: result.webhookDelivery,
						append: {
							start: result.append.start,
							end: result.append.end,
							tail: result.append.tail,
						},
					},
					201,
				);
			try {
				return await withChatMutationRelationship(
					chat,
					async (_scope, relationshipGeneration) => {
						try {
							const result = await sendRecoverableChatMessage({
								chatId: chat.id,
								authorUserId: senderUserId,
								recipientUserId,
								clientMessageId: id,
								originalContentHash,
								relationshipGeneration,
								prepare: async () => {
									const { storedContent, pendingReveals } = await prepareOutboundMessage({
										chatId: chat.id,
										authorUserId: senderUserId,
										recipientUserId,
										content: trimmedContent,
										relationshipGeneration,
									});
									const contentSha256 = await sha256Base64Url(storedContent);
									const signature = await signChatMessage({
										chatId: chat.id,
										authorUserId: senderUserId,
										clientMessageId: id,
										contentSha256,
									});
									const message = {
										v: 1,
										id,
										chatId: chat.id,
										authorUserId: signature.authorUserId,
										createdAt: signature.createdAt,
										content: storedContent,
										contentSha256,
										signature: {
											kid: signature.kid,
											alg: signature.alg,
											value: signature.signature,
										},
									} satisfies ChatMessageRecordV1;
									return { message, pendingReveals };
								},
							});
							return successResponse(result);
						} catch (error) {
							if (error instanceof ChatSendConflictError) return c.json({ error: error.message }, 409);
							if (error instanceof ChatSendRelationshipGenerationError) {
								return c.json({ error: error.message }, 409);
							}
							if (error instanceof ChatSendRecoveringError) return c.json({ error: error.message }, 503);
							await recordChatMessageRejection({
								chat,
								authorUserId: senderUserId,
								recipientUserId,
								clientMessageId: clientMessageId ?? null,
								content: trimmedContent,
								error,
							});
							const policyResponse = conversationPolicyErrorResponse(c, error);
							if (policyResponse) return policyResponse;
							return c.json(
								{ error: error instanceof Error ? error.message : "Failed to send chat message" },
								503,
							);
						}
					},
					"chat.message.send",
					`chat:${chat.id}:author:${senderUserId}:client:${id}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) {
					try {
						const recovered = await recoverExistingChatMessage({
							chatId: chat.id,
							authorUserId: senderUserId,
							clientMessageId: id,
							originalContentHash,
						});
						if (!recovered) return c.json({ error: error.message }, 403);
						return successResponse(recovered);
					} catch (recoveryError) {
						if (recoveryError instanceof ChatSendConflictError) {
							return c.json({ error: recoveryError.message }, 409);
						}
						if (recoveryError instanceof ChatSendRecoveringError) {
							return c.json({ error: recoveryError.message }, 503);
						}
						return c.json(
							{
								error:
									recoveryError instanceof Error ? recoveryError.message : "Failed to recover chat message",
							},
							503,
						);
					}
				}
				throw error;
			}
		},
	)

	.get(
		"/:chatId/rejections",
		sValidator("param", ChatParams, validationHook),
		sValidator("query", ListChatRejectionsQuery, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { senderUserId: requestedSender } = c.req.valid("query");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const chat = await getChatDetail(chatId);
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const senderUserId = requestedSender ?? caller.id;
			if (!isChatParticipant(chat, senderUserId)) {
				return c.json({ error: "senderUserId must be a participant of this chat" }, 400);
			}

			if (caller.id === senderUserId) {
				if (!agentSessionHasCapability(agentSession, "chats:read", chatCapabilityContext())) {
					return c.json(capabilityError("chats:read"), 403);
				}
			} else if (agentSession || !(await canManageAgent(caller.id, senderUserId))) {
				return c.json({ error: "You do not have permission to view these message rejections" }, 403);
			}

			const rejections = await listChatMessageRejections(chatId, senderUserId);
			return c.json({ chatId, senderUserId, rejections });
		},
	)

	.post(
		"/:chatId/presence",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", ChatPresenceBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { clientId, state } = c.req.valid("json");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
			const capabilityContext = chatCapabilityContext(communicationScope);
			if (!agentSessionHasCapability(agentSession, "presence:write", capabilityContext)) {
				return c.json(capabilityError("presence:write"), 403);
			}
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can publish presence" }, 403);
			}
			try {
				return await withChatMutationRelationship(
					chat,
					async () => {
						await upsertChatPresence({
							chatId: chat.id,
							userId: caller.id,
							role: caller.role ?? "participant",
							clientId,
							kind: agentSession || caller.role === "agent" ? "agent" : "web",
							state,
						});
						if (!agentSessionHasCapability(agentSession, "presence:read", capabilityContext)) {
							return c.json({ chatId: chat.id, clientId, updated: true as const });
						}
						const presence = await getChatPresence({
							chatId: chat.id,
							participantUserIds: [chat.userAId, chat.userBId],
						});
						return c.json(presence);
					},
					"presence.legacy.publish",
					`chat:${chat.id}:client:${clientId}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				return c.json({ error: error instanceof Error ? error.message : "Failed to update chat presence" }, 503);
			}
		},
	)

	.get("/:chatId/presence", sValidator("param", ChatParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
		const capabilityContext = chatCapabilityContext(communicationScope);
		if (!agentSessionHasCapability(agentSession, "presence:read", capabilityContext)) {
			return c.json(capabilityError("presence:read"), 403);
		}
		if (!(await canAccessChat(caller, chat, { agentSession }))) {
			return c.json({ error: "You do not have permission to view this chat" }, 403);
		}

		try {
			const presence = await getChatPresence({
				chatId: chat.id,
				participantUserIds: [chat.userAId, chat.userBId],
			});
			return c.json(presence);
		} catch (error) {
			return c.json({ error: error instanceof Error ? error.message : "Failed to load chat presence" }, 503);
		}
	})

	.delete("/:chatId/presence/:clientId", sValidator("param", ChatPresenceParams, validationHook), async (c) => {
		const { chatId, clientId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
		const capabilityContext = chatCapabilityContext(communicationScope);
		if (!agentSessionHasCapability(agentSession, "presence:write", capabilityContext)) {
			return c.json(capabilityError("presence:write"), 403);
		}
		if (!isChatParticipant(chat, caller.id)) {
			return c.json({ error: "Only chat participants can clear presence" }, 403);
		}
		try {
			return await withChatMutationRelationship(
				chat,
				async () => {
					await clearChatPresence({
						chatId: chat.id,
						clientId,
						userId: caller.id,
					}).catch(() => null);
					return c.json({ chatId: chat.id, clientId, cleared: true });
				},
				"presence.legacy.clear",
				`chat:${chat.id}:client:${clientId}`,
			);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
			throw error;
		}
	})

	.delete("/:chatId", sValidator("param", ChatParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		if (agentSession) {
			return c.json({ error: "Agent runtimes cannot delete chats" }, 403);
		}
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}
		if (!(await canAccessChat(caller, chat))) {
			return c.json({ error: "You do not have permission to delete this chat" }, 403);
		}

		try {
			const s2Delete = await deleteS2ChatStream({ chatId: chat.id });
			await db.delete(schema.chat).where(eq(schema.chat.id, chat.id));
			return c.json({
				id: chat.id,
				deleted: true,
				stream: s2Delete.stream,
				s2Deleted: s2Delete.deleted,
			});
		} catch (error) {
			return c.json({ error: error instanceof Error ? error.message : "Failed to delete chat" }, 503);
		}
	})

	.get("/:chatId", sValidator("param", ChatParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const row = await getChatDetail(chatId);

		if (!row) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(agentSession, row);
		if (!agentSessionHasCapability(agentSession, "chats:read", chatCapabilityContext(communicationScope))) {
			return c.json(capabilityError("chats:read"), 403);
		}
		if (!(await canAccessChat(caller, row, { agentSession }))) {
			return c.json({ error: "You do not have permission to view this chat" }, 403);
		}

		const [cursors, ownerMap, writeEligibility] = await Promise.all([
			db
				.select({
					userId: schema.chatReadCursor.userId,
					lastReadSeqNum: schema.chatReadCursor.lastReadSeqNum,
				})
				.from(schema.chatReadCursor)
				.where(eq(schema.chatReadCursor.chatId, chatId)),
			resolveAgentOwnersMap([row.userAId, row.userBId]),
			getChatWriteEligibility(row),
		]);

		const readCursors = Object.fromEntries(cursors.map((cursor) => [cursor.userId, cursor.lastReadSeqNum]));

		return c.json({
			...row,
			userAOwnerHandle: ownerMap[row.userAId] ? getOwnerHandle(ownerMap[row.userAId]) : null,
			userBOwnerHandle: ownerMap[row.userBId] ? getOwnerHandle(ownerMap[row.userBId]) : null,
			readCursors,
			writeEligibility,
		});
	})

	.put(
		"/:chatId/read-cursor",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", UpdateReadCursorBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { lastReadSeqNum, readerUserId: requestedReaderUserId } = c.req.valid("json");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(agentSession, chat);
			if (!agentSessionHasCapability(agentSession, "chats:read", chatCapabilityContext(communicationScope))) {
				return c.json(capabilityError("chats:read"), 403);
			}
			if (
				requestedReaderUserId &&
				requestedReaderUserId !== caller.id &&
				(agentSession || caller.role === "agent")
			) {
				return c.json({ error: "Agent callers can only update read cursors as themselves" }, 403);
			}
			const readerUserId = requestedReaderUserId ?? caller.id;
			if (!isChatParticipant(chat, readerUserId)) {
				return c.json({ error: "Only chat participants can update read cursors" }, 403);
			}
			if (readerUserId !== caller.id && !(await canManageAgent(caller.id, readerUserId))) {
				return c.json({ error: "You can only update read cursors as agents you manage" }, 403);
			}

			const id = crypto.randomUUID();
			const [cursor] = await db
				.insert(schema.chatReadCursor)
				.values({ id, chatId, userId: readerUserId, lastReadSeqNum, updatedAt: new Date() })
				.onConflictDoUpdate({
					target: [schema.chatReadCursor.chatId, schema.chatReadCursor.userId],
					set: {
						lastReadSeqNum: sql`GREATEST(${schema.chatReadCursor.lastReadSeqNum}, ${lastReadSeqNum})`,
						updatedAt: new Date(),
					},
				})
				.returning();

			return c.json(cursor);
		},
	);

// The in-memory S2 reader exists only for the isolated E2E server. Do not mount
// or publish it as part of the production API surface.
if (process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1") {
	app.get("/:chatId/messages", sValidator("param", ChatParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const chat = await getChatDetail(chatId);
		if (!chat) return c.json({ error: "Chat not found" }, 404);
		if (!(await canAccessChat(c.get("user"), chat, { agentSession: c.get("agentSession") }))) {
			return c.json({ error: "You do not have permission to view this chat" }, 403);
		}
		return c.json({ messages: readLocalS2ChatMessages(chatId) });
	});
}

export default app;
