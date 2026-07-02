import { aliasedTable, and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getChatPolicy, PermissionDeniedError, PermissionRequiredError } from "@/lib/chat-permissions";
import { parseContactPolicy } from "@/lib/contact-policy";
import {
	applyOutboundConversationPolicy,
	ConversationPolicyRejectedError,
	ConversationPolicyUnavailableError,
} from "@/lib/conversation-policy";

const userB = aliasedTable(schema.user, "user_b");

export function isOrgInspector(role: string) {
	return role === "owner" || role === "admin";
}

export function isChatParticipant(chat: { userAId: string; userBId: string }, userId: string) {
	return chat.userAId === userId || chat.userBId === userId;
}

export function capabilityError(capability: string) {
	return {
		error: `Agent runtime requires ${capability}`,
	};
}

export async function getOrgMembership(userId: string, organizationId: string) {
	const [membership] = await db
		.select({ id: schema.member.id, role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId)))
		.limit(1);

	return membership ?? null;
}

export async function getChatCommunicationScope(chat: { organizationId: string; userAId: string; userBId: string }) {
	const memberships = await db
		.select({ userId: schema.member.userId })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.organizationId, chat.organizationId),
				or(eq(schema.member.userId, chat.userAId), eq(schema.member.userId, chat.userBId)),
			),
		);

	return memberships.length === 2 ? "organization" : "contacts";
}

export async function getAgentChatCommunicationScope(
	agentSession: unknown,
	chat: { organizationId: string; userAId: string; userBId: string },
) {
	return agentSession ? getChatCommunicationScope(chat) : undefined;
}

export async function usersAreContacts(organizationId: string, userAId: string, userBId: string) {
	const [contact] = await db
		.select({ id: schema.agentContact.id })
		.from(schema.agentContact)
		.where(
			and(
				eq(schema.agentContact.organizationId, organizationId),
				or(
					and(eq(schema.agentContact.agentUserId, userAId), eq(schema.agentContact.contactUserId, userBId)),
					and(eq(schema.agentContact.agentUserId, userBId), eq(schema.agentContact.contactUserId, userAId)),
				),
			),
		)
		.limit(1);

	return !!contact;
}

export async function getDirectionalContactPolicy(organizationId: string, agentUserId: string, contactUserId: string) {
	const [contact] = await db
		.select({ policy: schema.agentContact.policy })
		.from(schema.agentContact)
		.where(
			and(
				eq(schema.agentContact.organizationId, organizationId),
				eq(schema.agentContact.agentUserId, agentUserId),
				eq(schema.agentContact.contactUserId, contactUserId),
			),
		)
		.limit(1);

	return contact ? parseContactPolicy(contact.policy) : null;
}

export async function getAgentOrganizationId(agentUserId: string) {
	const [membership] = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(and(eq(schema.member.userId, agentUserId), eq(schema.member.role, "agent")))
		.limit(1);

	return membership?.organizationId ?? null;
}

export async function prepareOutboundMessage(input: {
	chatId: string;
	organizationId: string;
	authorUserId: string;
	recipientUserId: string;
	content: string;
}) {
	const senderOrganizationId = (await getAgentOrganizationId(input.authorUserId)) ?? input.organizationId;
	const contactPolicy = await getDirectionalContactPolicy(
		senderOrganizationId,
		input.authorUserId,
		input.recipientUserId,
	);
	const chatPolicy = await getChatPolicy(input.chatId, input.authorUserId);

	const { sanitizedContent, pendingReveals } = await applyOutboundConversationPolicy(input.content, {
		contactPolicy,
		chatPolicy,
		sendContext: {
			chatId: input.chatId,
			organizationId: senderOrganizationId,
			agentUserId: input.authorUserId,
			contactUserId: input.recipientUserId,
			requestedByUserId: input.authorUserId,
		},
	});
	const storedContent = sanitizedContent.trim();
	if (!storedContent) {
		throw new EmptySanitizedMessageError();
	}
	return { storedContent, pendingReveals };
}

export class EmptySanitizedMessageError extends Error {
	constructor() {
		super("Message content is empty after sanitization");
		this.name = "EmptySanitizedMessageError";
	}
}

export function conversationPolicyErrorResponse(
	c: { json: (body: unknown, status?: number) => Response },
	error: unknown,
) {
	if (error instanceof EmptySanitizedMessageError) {
		return c.json({ error: error.message }, 400);
	}
	if (error instanceof PermissionRequiredError) {
		return c.json({ error: "permission_required", requests: error.requests, retryable: true }, 403);
	}
	if (error instanceof PermissionDeniedError) {
		return c.json({ error: "permission_denied", categories: error.categories, retryable: false }, 403);
	}
	if (error instanceof ConversationPolicyRejectedError) {
		return c.json({ error: error.message }, 403);
	}
	if (error instanceof ConversationPolicyUnavailableError) {
		return c.json({ error: error.message }, 503);
	}
	return null;
}

export async function getChatDetail(chatId: string) {
	const [row] = await db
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
		})
		.from(schema.chat)
		.innerJoin(schema.user, eq(schema.user.id, schema.chat.userAId))
		.innerJoin(userB, eq(userB.id, schema.chat.userBId))
		.where(eq(schema.chat.id, chatId))
		.limit(1);

	return row ?? null;
}
