import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, eq, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { resolveAgentIdentifier } from "@/lib/agent-handles";
import { agentHandleErrorResponse } from "@/lib/api-error-responses";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";
import { listChatMessageRejections, recordChatMessageRejection } from "@/lib/chat-rejections";
import {
	capabilityError,
	conversationPolicyErrorResponse,
	getAgentChatCommunicationScope,
	getAgentOrganizationId,
	getChatDetail,
	getDirectionalContactPolicy,
	getOrgMembership,
	isChatParticipant,
	isOrgInspector,
	prepareOutboundMessage,
	usersAreContacts,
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

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get("/", sValidator("query", ListChatsQuery, validationHook), async (c) => {
		const { organizationId: orgId, targetUserHandle } = c.req.valid("query");
		let { targetUserId } = c.req.valid("query");
		const caller = c.get("user");
		if (
			!agentSessionHasCapability(c.get("agentSession"), "chats:list", {
				organizationId: orgId,
				scope: "organization",
			})
		) {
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
		const callerMembership = await getOrgMembership(caller.id, orgId);
		const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
		const conditions = [eq(schema.chat.organizationId, orgId)];
		if (targetUserId) {
			const targetCondition = or(
				and(eq(schema.chat.userAId, caller.id), eq(schema.chat.userBId, targetUserId)),
				and(eq(schema.chat.userAId, targetUserId), eq(schema.chat.userBId, caller.id)),
			);
			if (targetCondition) {
				conditions.push(targetCondition);
			}
		}
		if (!canInspectOrg) {
			if (targetUserId && !(await getDirectionalContactPolicy(orgId, targetUserId, caller.id))) {
				return c.json({ error: "Users must be contacts to list shared contact chats" }, 403);
			}
			const participantCondition = or(eq(schema.chat.userAId, caller.id), eq(schema.chat.userBId, caller.id));
			if (participantCondition) {
				conditions.push(participantCondition);
			}
		}

		const chats = await db
			.select({
				id: schema.chat.id,
				organizationId: schema.chat.organizationId,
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

		return c.json(chats);
	})

	.post("/", sValidator("json", CreateChatBody, validationHook), async (c) => {
		const { organizationId: orgId, userAHandle, userBHandle } = c.req.valid("json");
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
		const callerMembership = await getOrgMembership(caller.id, orgId);

		if (userAId === userBId) {
			return c.json({ error: "Cannot create a chat with yourself" }, 400);
		}

		const [userAMembership, userBMembership] = await Promise.all([
			getOrgMembership(userAId, orgId),
			getOrgMembership(userBId, orgId),
		]);
		const communicationScope = userAMembership && userBMembership ? "organization" : "contacts";
		if (
			!agentSessionHasCapability(c.get("agentSession"), "chats:create", {
				organizationId: orgId,
				scope: "organization",
				communicationScope,
			})
		) {
			return c.json(capabilityError("chats:create"), 403);
		}

		if (!userAMembership || !userBMembership) {
			const otherUserId = caller.id === userAId ? userBId : caller.id === userBId ? userAId : null;
			if (otherUserId) {
				if (!(await getDirectionalContactPolicy(orgId, otherUserId, caller.id))) {
					return c.json({ error: "You can only chat with your own agents or approved contacts" }, 400);
				}
			} else if (!(await usersAreContacts(orgId, userAId, userBId))) {
				return c.json({ error: "You can only chat with your own agents or approved contacts" }, 400);
			}
		}

		const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
		if (!canInspectOrg && caller.id !== userAId && caller.id !== userBId) {
			return c.json({ error: "You can only create chats you participate in" }, 403);
		}

		const [sortedA, sortedB] = [userAId, userBId].sort();

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(schema.chat)
			.values({ id, organizationId: orgId, userAId: sortedA, userBId: sortedB })
			.returning();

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
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
			) {
				return c.json(capabilityError("chats:read"), 403);
			}
			if (mode === "read-write") {
				const agentSession = c.get("agentSession");
				if (
					agentSession &&
					!agentSessionHasCapability(agentSession, "chats:send", {
						organizationId: chat.organizationId,
						scope: "organization",
						communicationScope,
					})
				) {
					return c.json(capabilityError("chats:send"), 403);
				}
			}

			const callerMembership = await getOrgMembership(caller.id, chat.organizationId);
			const isParticipant = isChatParticipant(chat, caller.id);
			const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
			if (!isParticipant && !canInspectOrg) {
				return c.json({ error: "You do not have permission to view this chat" }, 403);
			}

			if (mode === "read-write" && !isParticipant) {
				return c.json({ error: "Only chat participants can write to this chat" }, 403);
			}

			try {
				const access = await issueS2ChatAccessToken({
					organizationId: chat.organizationId,
					chatId: chat.id,
					mode,
				});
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
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			const agentSession = c.get("agentSession");
			if (
				agentSession &&
				!agentSessionHasCapability(agentSession, "chats:send", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
			) {
				return c.json(capabilityError("chats:send"), 403);
			}

			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can sign messages for this chat" }, 403);
			}

			const trimmedContent = content.trim();
			try {
				const recipientUserId = chat.userAId === caller.id ? chat.userBId : chat.userAId;
				const { storedContent, pendingReveals } = await prepareOutboundMessage({
					chatId: chat.id,
					organizationId: chat.organizationId,
					authorUserId: caller.id,
					recipientUserId,
					content: trimmedContent,
				});
				const contentSha256 = await sha256Base64Url(storedContent);
				const signature = await signChatMessage({
					organizationId: chat.organizationId,
					chatId: chat.id,
					authorUserId: caller.id,
					clientMessageId,
					contentSha256,
				});
				// The signed record is the durability unit for direct append: the caller may append it to S2
				// later, so reveal tokens must resolve as soon as a signature over tokenized content exists.
				await persistGrantReveals(pendingReveals);
				return c.json({ ...signature, contentSha256, sanitizedContent: storedContent });
			} catch (error) {
				const recipientUserId = chat.userAId === caller.id ? chat.userBId : chat.userAId;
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
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			const agentSession = c.get("agentSession");
			if (
				agentSession &&
				!agentSessionHasCapability(agentSession, "chats:send", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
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
				const recipientUserId = chat.userAId === caller.id ? chat.userBId : chat.userAId;
				const { storedContent, pendingReveals } = await prepareOutboundMessage({
					chatId: chat.id,
					organizationId: chat.organizationId,
					authorUserId: caller.id,
					recipientUserId,
					content: trimmedContent,
				});

				const id = clientMessageId ?? crypto.randomUUID();
				const contentSha256 = await sha256Base64Url(storedContent);
				const signature = await signChatMessage({
					organizationId: chat.organizationId,
					chatId: chat.id,
					authorUserId: caller.id,
					clientMessageId: id,
					contentSha256,
				});
				const message = {
					v: 1,
					id,
					chatId: chat.id,
					organizationId: chat.organizationId,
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
					// The message is already durable; unpersisted reveals render pending and can be backfilled by a later send.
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
				const recipientUserId = chat.userAId === caller.id ? chat.userBId : chat.userAId;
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
			const chat = await getChatDetail(chatId);
			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const senderUserId = requestedSender ?? caller.id;
			if (!isChatParticipant(chat, senderUserId)) {
				return c.json({ error: "senderUserId must be a participant of this chat" }, 400);
			}
			const senderOrg = (await getAgentOrganizationId(senderUserId)) ?? chat.organizationId;

			if (caller.id === senderUserId) {
				if (
					!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
						organizationId: senderOrg,
						scope: "organization",
					})
				) {
					return c.json(capabilityError("chats:read"), 403);
				}
			} else if (!(await requireOrgAdmin(caller.id, senderOrg))) {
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
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "presence:write", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				}) &&
				!agentSessionHasCapability(c.get("agentSession"), "chats:presence", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
			) {
				return c.json(capabilityError("chats:presence"), 403);
			}

			const callerMembership = await getOrgMembership(caller.id, chat.organizationId);
			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only chat participants can publish presence" }, 403);
			}

			await upsertChatPresence({
				organizationId: chat.organizationId,
				chatId: chat.id,
				userId: caller.id,
				role: callerMembership?.role ?? "contact",
				clientId,
				kind: c.get("agentSession") || caller.role === "agent" ? "agent" : "web",
				state,
			}).catch(() => null);
			const presence = await getChatPresence({
				organizationId: chat.organizationId,
				chatId: chat.id,
				participantUserIds: [chat.userAId, chat.userBId],
			});
			return c.json(presence);
		},
	)

	.get("/:chatId/presence", sValidator("param", ChatParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const caller = c.get("user");
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
		if (
			!agentSessionHasCapability(c.get("agentSession"), "presence:read", {
				organizationId: chat.organizationId,
				scope: "organization",
				communicationScope,
			}) &&
			!agentSessionHasCapability(c.get("agentSession"), "chats:presence", {
				organizationId: chat.organizationId,
				scope: "organization",
				communicationScope,
			})
		) {
			return c.json(capabilityError("chats:presence"), 403);
		}

		const callerMembership = await getOrgMembership(caller.id, chat.organizationId);
		const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
		if (!canInspectOrg && !isChatParticipant(chat, caller.id)) {
			return c.json({ error: "You do not have permission to view this chat" }, 403);
		}

		const presence = await getChatPresence({
			organizationId: chat.organizationId,
			chatId: chat.id,
			participantUserIds: [chat.userAId, chat.userBId],
		});
		return c.json(presence);
	})

	.delete("/:chatId/presence/:clientId", sValidator("param", ChatPresenceParams, validationHook), async (c) => {
		const { chatId, clientId } = c.req.valid("param");
		const caller = c.get("user");
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
		if (
			!agentSessionHasCapability(c.get("agentSession"), "presence:write", {
				organizationId: chat.organizationId,
				scope: "organization",
				communicationScope,
			}) &&
			!agentSessionHasCapability(c.get("agentSession"), "chats:presence", {
				organizationId: chat.organizationId,
				scope: "organization",
				communicationScope,
			})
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
		if (c.get("agentSession")) {
			return c.json({ error: "Agent runtimes cannot delete chats" }, 403);
		}
		const chat = await getChatDetail(chatId);

		if (!chat) {
			return c.json({ error: "Chat not found" }, 404);
		}

		const callerMembership = await getOrgMembership(caller.id, chat.organizationId);
		const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
		if (!canInspectOrg && !isChatParticipant(chat, caller.id)) {
			return c.json({ error: "You do not have permission to delete this chat" }, 403);
		}

		try {
			const s2Delete = await deleteS2ChatStream({
				organizationId: chat.organizationId,
				chatId: chat.id,
			});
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
		const row = await getChatDetail(chatId);

		if (!row) {
			return c.json({ error: "Chat not found" }, 404);
		}
		const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), row);
		if (
			!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
				organizationId: row.organizationId,
				scope: "organization",
				communicationScope,
			})
		) {
			return c.json(capabilityError("chats:read"), 403);
		}

		const callerMembership = await getOrgMembership(caller.id, row.organizationId);
		const canInspectOrg = callerMembership ? isOrgInspector(callerMembership.role) : false;
		if (!canInspectOrg && !isChatParticipant(row, caller.id)) {
			return c.json({ error: "You do not have permission to view this chat" }, 403);
		}

		const cursors = await db
			.select({
				userId: schema.chatReadCursor.userId,
				lastReadSeqNum: schema.chatReadCursor.lastReadSeqNum,
			})
			.from(schema.chatReadCursor)
			.where(eq(schema.chatReadCursor.chatId, chatId));

		const readCursors = Object.fromEntries(cursors.map((c) => [c.userId, c.lastReadSeqNum]));

		return c.json({ ...row, readCursors });
	})

	.put(
		"/:chatId/read-cursor",
		sValidator("param", ChatParams, validationHook),
		sValidator("json", UpdateReadCursorBody, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { lastReadSeqNum } = c.req.valid("json");
			const caller = c.get("user");
			const chat = await getChatDetail(chatId);

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
			) {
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
