import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, eq, inArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { resolveAgentIdentifier } from "@/lib/agent-handles";
import {
	canManageAgent,
	getAgentOwnerAccessForTargets,
	getOwnerHandle,
	resolveAgentOwnersMap,
} from "@/lib/agent-ownership";
import { agentHandleErrorResponse } from "@/lib/api-error-responses";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { listChatMessageRejections, recordChatMessageRejection } from "@/lib/chat-rejections";
import {
	canAccessChat,
	capabilityError,
	conversationPolicyErrorResponse,
	getAccessibleChatParticipantIds,
	getAgentChatCommunicationScope,
	getChatCommunicationScope,
	getChatDetail,
	isChatParticipant,
	prepareOutboundMessage,
	usersAreContacts,
	usersShareOwnerScope,
} from "@/lib/chats";
import { persistGrantReveals } from "@/lib/conversation-policy";
import { clearChatPresence, getChatPresence, upsertChatPresence } from "@/lib/presence";
import { rateLimit } from "@/lib/rate-limit";
import {
	appendChatMessage,
	type ChatMessageRecordV1,
	deleteS2ChatStream,
	issueS2ChatAccessToken,
	sha256Base64Url,
	signChatMessage,
} from "@/lib/s2-chat";
import { validationHook } from "@/lib/validators";
import { enqueueWebhookDeliveriesForMessage } from "@/lib/webhook-delivery";
import {
	ChatMessageSignatureBody,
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

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get("/", sValidator("query", ListChatsQuery, validationHook), async (c) => {
		const { targetUserHandle } = c.req.valid("query");
		let { targetUserId } = c.req.valid("query");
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

		const chats = await db
			.select({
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
			.where(and(...conditions))
			.orderBy(schema.chat.createdAt);

		const ownerMap = await resolveAgentOwnersMap(
			Array.from(new Set(chats.flatMap((chat) => [chat.userAId, chat.userBId]))),
		);
		return c.json(
			chats.map((chat) => ({
				...chat,
				userAOwnerHandle: ownerMap[chat.userAId] ? getOwnerHandle(ownerMap[chat.userAId]) : null,
				userBOwnerHandle: ownerMap[chat.userBId] ? getOwnerHandle(ownerMap[chat.userBId]) : null,
			})),
		);
	})

	.post("/", sValidator("json", CreateChatBody, validationHook), async (c) => {
		const { userAHandle, userBHandle } = c.req.valid("json");
		let { userAId, userBId } = c.req.valid("json");
		const caller = c.get("user");
		try {
			const [userA, userB] = await Promise.all([
				resolveAgentIdentifier({
					userId: userAId,
					handle: userAHandle,
					userIdField: "userAId",
					handleField: "userAHandle",
				}),
				resolveAgentIdentifier({
					userId: userBId,
					handle: userBHandle,
					userIdField: "userBId",
					handleField: "userBHandle",
				}),
			]);
			userAId = userA.userId;
			userBId = userB.userId;
		} catch (error) {
			const response = agentHandleErrorResponse(c, error);
			if (response) return response;
			throw error;
		}
		if (!userAId || !userBId) {
			return c.json({ error: "userAId or userAHandle, and userBId or userBHandle, are required" }, 400);
		}
		if (userAId === userBId) {
			return c.json({ error: "Cannot create a chat with yourself" }, 400);
		}

		const callerIsParticipant = caller.id === userAId || caller.id === userBId;
		const ownerAccess =
			!callerIsParticipant && caller.role !== "agent"
				? await getAgentOwnerAccessForTargets(caller.id, [userAId, userBId])
				: { manageable: new Set<string>() };
		const callerOwnsParticipant =
			callerIsParticipant || ownerAccess.manageable.has(userAId) || ownerAccess.manageable.has(userBId);
		if (!callerOwnsParticipant) {
			return c.json({ error: "You can only create chats for yourself or agents you manage" }, 403);
		}

		const [sameOwnerScope, contactExists] = await Promise.all([
			usersShareOwnerScope(userAId, userBId),
			usersAreContacts(userAId, userBId),
		]);
		if (!sameOwnerScope && !contactExists) {
			return c.json({ error: "Participants must share an owner scope or be contacts" }, 403);
		}

		const communicationScope = await getChatCommunicationScope({ userAId, userBId });
		if (
			!agentSessionHasCapability(c.get("agentSession"), "chats:create", chatCapabilityContext(communicationScope))
		) {
			return c.json(capabilityError("chats:create"), 403);
		}

		const [sortedA, sortedB] = [userAId, userBId].sort();
		const id = crypto.randomUUID();
		const [created] = await db.insert(schema.chat).values({ id, userAId: sortedA, userBId: sortedB }).returning();

		return c.json({ ...created, created: true }, 201);
	})

	.post(
		"/:chatId/s2-access",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", S2ChatAccessBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { mode } = c.req.valid("json");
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
				mode === "read-write" &&
				!agentSessionHasCapability(agentSession, "chats:send", chatCapabilityContext(communicationScope))
			) {
				return c.json(capabilityError("chats:send"), 403);
			}
			if (!(await canAccessChat(caller, chat, { agentSession }))) {
				return c.json({ error: "You do not have permission to view this chat" }, 403);
			}
			if (mode === "read-write" && !isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can write to this chat" }, 403);
			}

			try {
				const access = await issueS2ChatAccessToken({ chatId: chat.id, mode });
				return c.json(access);
			} catch (error) {
				return c.json({ error: error instanceof Error ? error.message : "Failed to issue S2 chat access" }, 503);
			}
		},
	)

	.post(
		"/:chatId/message-signature",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", ChatMessageSignatureBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { clientMessageId, content } = c.req.valid("json");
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
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can sign messages for this chat" }, 403);
			}

			const trimmedContent = content.trim();
			try {
				const recipientUserId = otherParticipant(chat, caller.id);
				const { storedContent, pendingReveals } = await prepareOutboundMessage({
					chatId: chat.id,
					authorUserId: caller.id,
					recipientUserId,
					content: trimmedContent,
				});
				const contentSha256 = await sha256Base64Url(storedContent);
				const signature = await signChatMessage({
					chatId: chat.id,
					authorUserId: caller.id,
					clientMessageId,
					contentSha256,
				});
				await persistGrantReveals(pendingReveals);
				return c.json({ ...signature, contentSha256, sanitizedContent: storedContent });
			} catch (error) {
				const recipientUserId = otherParticipant(chat, caller.id);
				await recordChatMessageRejection({
					chat,
					authorUserId: caller.id,
					recipientUserId,
					clientMessageId: clientMessageId ?? null,
					content: trimmedContent,
					error,
				});
				const policyResponse = conversationPolicyErrorResponse(c, error);
				if (policyResponse) return policyResponse;
				return c.json({ error: error instanceof Error ? error.message : "Failed to sign chat message" }, 503);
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
			const { content, clientMessageId } = c.req.valid("json");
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
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can send messages for this chat" }, 403);
			}

			const trimmedContent = content.trim();
			if (!trimmedContent) {
				return c.json({ error: "Message content is required" }, 400);
			}

			try {
				const recipientUserId = otherParticipant(chat, caller.id);
				const { storedContent, pendingReveals } = await prepareOutboundMessage({
					chatId: chat.id,
					authorUserId: caller.id,
					recipientUserId,
					content: trimmedContent,
				});

				const id = clientMessageId ?? crypto.randomUUID();
				const contentSha256 = await sha256Base64Url(storedContent);
				const signature = await signChatMessage({
					chatId: chat.id,
					authorUserId: caller.id,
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
				const append = await appendChatMessage({ record: message });
				try {
					await persistGrantReveals(pendingReveals);
				} catch (error) {
					console.error("[chat-reveals] Failed to persist chat grant reveals", {
						chatId: chat.id,
						messageId: message.id,
						error: error instanceof Error ? error.message : String(error),
					});
				}
				let webhookDelivery: { enqueued: number; error?: string };
				try {
					webhookDelivery = await enqueueWebhookDeliveriesForMessage({
						message,
						append,
						targetAgentUserId: recipientUserId,
					});
				} catch (error) {
					console.error("[webhook-delivery] Failed to enqueue chat message delivery", {
						chatId: chat.id,
						messageId: message.id,
						targetAgentUserId: recipientUserId,
						error: error instanceof Error ? error.message : String(error),
					});
					webhookDelivery = {
						enqueued: 0,
						error: "Failed to enqueue hosted-agent webhook delivery",
					};
				}
				return c.json(
					{
						message,
						webhookDelivery,
						append: {
							start: append.start,
							end: append.end,
							tail: append.tail,
						},
					},
					201,
				);
			} catch (error) {
				const recipientUserId = otherParticipant(chat, caller.id);
				await recordChatMessageRejection({
					chat,
					authorUserId: caller.id,
					recipientUserId,
					clientMessageId: clientMessageId ?? null,
					content: trimmedContent,
					error,
				});
				const policyResponse = conversationPolicyErrorResponse(c, error);
				if (policyResponse) return policyResponse;
				return c.json({ error: error instanceof Error ? error.message : "Failed to send chat message" }, 503);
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
			if (
				!agentSessionHasCapability(agentSession, "presence:write", capabilityContext) &&
				!agentSessionHasCapability(agentSession, "chats:presence", capabilityContext)
			) {
				return c.json(capabilityError("chats:presence"), 403);
			}
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can publish presence" }, 403);
			}

			try {
				await upsertChatPresence({
					chatId: chat.id,
					userId: caller.id,
					role: caller.role ?? "participant",
					clientId,
					kind: agentSession || caller.role === "agent" ? "agent" : "web",
					state,
				});
				const presence = await getChatPresence({
					chatId: chat.id,
					participantUserIds: [chat.userAId, chat.userBId],
				});
				return c.json(presence);
			} catch (error) {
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
		if (
			!agentSessionHasCapability(agentSession, "presence:read", capabilityContext) &&
			!agentSessionHasCapability(agentSession, "chats:presence", capabilityContext)
		) {
			return c.json(capabilityError("chats:presence"), 403);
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
		if (
			!agentSessionHasCapability(agentSession, "presence:write", capabilityContext) &&
			!agentSessionHasCapability(agentSession, "chats:presence", capabilityContext)
		) {
			return c.json(capabilityError("chats:presence"), 403);
		}
		if (!isChatParticipant(chat, caller.id)) {
			return c.json({ error: "Only chat participants can clear presence" }, 403);
		}

		await clearChatPresence({
			chatId: chat.id,
			clientId,
			userId: caller.id,
		}).catch(() => null);
		return c.json({ chatId: chat.id, clientId, cleared: true });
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

		const [cursors, ownerMap] = await Promise.all([
			db
				.select({
					userId: schema.chatReadCursor.userId,
					lastReadSeqNum: schema.chatReadCursor.lastReadSeqNum,
				})
				.from(schema.chatReadCursor)
				.where(eq(schema.chatReadCursor.chatId, chatId)),
			resolveAgentOwnersMap([row.userAId, row.userBId]),
		]);

		const readCursors = Object.fromEntries(cursors.map((cursor) => [cursor.userId, cursor.lastReadSeqNum]));

		return c.json({
			...row,
			userAOwnerHandle: ownerMap[row.userAId] ? getOwnerHandle(ownerMap[row.userAId]) : null,
			userBOwnerHandle: ownerMap[row.userBId] ? getOwnerHandle(ownerMap[row.userBId]) : null,
			readCursors,
		});
	})

	.put(
		"/:chatId/read-cursor",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", UpdateReadCursorBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { lastReadSeqNum } = c.req.valid("json");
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
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can update read cursors" }, 403);
			}

			const id = crypto.randomUUID();
			const [cursor] = await db
				.insert(schema.chatReadCursor)
				.values({ id, chatId, userId: caller.id, lastReadSeqNum, updatedAt: new Date() })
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

export default app;
