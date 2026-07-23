import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	type AgentOwnershipRow,
	agentOwnershipRowsShareOwner,
	getAgentOwnerAccessForTargets,
	listManagedAgentUserIds,
} from "@server/features/agents/agent-ownership";
import type { AuthenticatedAuthType } from "@server/features/auth/auth";
import { getChatPolicy, PermissionDeniedError, PermissionRequiredError } from "@server/features/chat/chat-permissions";
import {
	applyOutboundConversationPolicy,
	ConversationPolicyRejectedError,
	ConversationPolicyUnavailableError,
} from "@server/features/chat/conversation-policy";
import { appendChatControlEvent, type ChatControlEvent } from "@server/features/chat/s2-chat";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import {
	ContactRelationshipInactiveError,
	isActiveContactRelationship,
	withChatParticipantMutation,
	withContactRelationshipMutation,
} from "@server/features/contacts/contact-relationships";
import { aliasedTable, and, eq, or } from "drizzle-orm";

const userB = aliasedTable(schema.user, "user_b");

export type ActiveChatAgent = AgentOwnershipRow & {
	banned: boolean | null;
	role: string | null;
};

/** Resolve an agent that is safe to persist as a chat participant. */
export async function getActiveChatAgent(agentUserId: string): Promise<ActiveChatAgent | null> {
	const [agent] = await db
		.select({
			agentUserId: schema.user.id,
			role: schema.user.role,
			banned: schema.user.banned,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.user)
		.innerJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.where(eq(schema.user.id, agentUserId))
		.limit(1);

	if (!agent || agent.role !== "agent" || agent.banned === true) return null;
	if (agent.ownerType === "user" && (!agent.ownerUserId || agent.ownerOrgId)) {
		return null;
	}
	if (agent.ownerType === "organization" && (!agent.ownerOrgId || agent.ownerUserId)) {
		return null;
	}
	return agent;
}

export function activeChatAgentsShareOwner(left: ActiveChatAgent, right: ActiveChatAgent) {
	return agentOwnershipRowsShareOwner(left, right);
}

export function isChatParticipant(chat: { userAId: string; userBId: string }, userId: string) {
	return chat.userAId === userId || chat.userBId === userId;
}

export async function canAccessChat(
	caller: { id: string; role?: string | null },
	chat: { userAId: string; userBId: string },
	opts: { agentSession?: unknown } = {},
) {
	if (isChatParticipant(chat, caller.id)) {
		return true;
	}
	if (opts.agentSession || caller.role === "agent") {
		return false;
	}
	const { manageable } = await getAgentOwnerAccessForTargets(caller.id, [chat.userAId, chat.userBId]);
	return manageable.has(chat.userAId) || manageable.has(chat.userBId);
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

async function getParticipantScopeKeys(userId: string) {
	const scopes = new Set<string>();
	const [user] = await db
		.select({ role: schema.user.role })
		.from(schema.user)
		.where(eq(schema.user.id, userId))
		.limit(1);

	if (user?.role !== "agent") {
		scopes.add(`user:${userId}`);
		const memberships = await db
			.select({ organizationId: schema.member.organizationId, role: schema.member.role })
			.from(schema.member)
			.where(eq(schema.member.userId, userId));
		for (const membership of memberships) {
			scopes.add(`org:${membership.organizationId}`);
		}
	}

	const [ownership] = await db
		.select({
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, userId))
		.limit(1);

	if (ownership?.ownerType === "user" && ownership.ownerUserId) {
		scopes.add(`user:${ownership.ownerUserId}`);
	}
	if (ownership?.ownerType === "organization" && ownership.ownerOrgId) {
		scopes.add(`org:${ownership.ownerOrgId}`);
	}

	return scopes;
}

export async function usersShareOwnerScope(userAId: string, userBId: string) {
	const [userAScopes, userBScopes] = await Promise.all([
		getParticipantScopeKeys(userAId),
		getParticipantScopeKeys(userBId),
	]);
	for (const scope of userAScopes) {
		if (userBScopes.has(scope)) {
			return true;
		}
	}
	return false;
}

export async function getChatCommunicationScope(chat: { userAId: string; userBId: string }) {
	return (await usersShareOwnerScope(chat.userAId, chat.userBId)) ? "internal" : "contacts";
}

export async function getAgentChatCommunicationScope(
	agentSession: unknown,
	chat: { userAId: string; userBId: string },
) {
	return agentSession ? getChatCommunicationScope(chat) : undefined;
}

export async function usersAreContacts(userAId: string, userBId: string) {
	const pair = [userAId, userBId].sort() as [string, string];
	const contacts = await db
		.select({ agentUserId: schema.agentContact.agentUserId, contactUserId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.innerJoin(
			schema.contactRelationship,
			and(
				eq(schema.contactRelationship.userAId, pair[0]),
				eq(schema.contactRelationship.userBId, pair[1]),
				eq(schema.contactRelationship.status, "active"),
			),
		)
		.where(
			or(
				and(eq(schema.agentContact.agentUserId, userAId), eq(schema.agentContact.contactUserId, userBId)),
				and(eq(schema.agentContact.agentUserId, userBId), eq(schema.agentContact.contactUserId, userAId)),
			),
		)
		.limit(2);

	return (
		contacts.some((row) => row.agentUserId === userAId && row.contactUserId === userBId) &&
		contacts.some((row) => row.agentUserId === userBId && row.contactUserId === userAId)
	);
}

export class ContactRelationshipRequiredError extends Error {
	constructor() {
		super("External chat mutations require an active bilateral contact relationship");
		this.name = "ContactRelationshipRequiredError";
	}
}

export type ChatWriteEligibility =
	| { allowed: true; scope: "internal" | "contacts"; reason: null }
	| { allowed: false; scope: null; reason: "contact_inactive" };

/** Relationship-level write eligibility for chat detail responses; mutation routes remain authoritative. */
export async function getChatWriteEligibility(chat: {
	userAId: string;
	userBId: string;
}): Promise<ChatWriteEligibility> {
	if (await usersShareOwnerScope(chat.userAId, chat.userBId)) {
		return { allowed: true, scope: "internal", reason: null };
	}
	if (await isActiveContactRelationship(chat.userAId, chat.userBId)) {
		return { allowed: true, scope: "contacts", reason: null };
	}
	return { allowed: false, scope: null, reason: "contact_inactive" };
}

/** Fail-closed gate shared by every external-chat mutation path. */
export async function assertChatMutationAllowed(chat: { userAId: string; userBId: string }) {
	if (await usersShareOwnerScope(chat.userAId, chat.userBId)) return "internal" as const;
	if (await usersAreContacts(chat.userAId, chat.userBId)) return "contacts" as const;
	throw new ContactRelationshipRequiredError();
}

/**
 * Runs a chat mutation while the relationship generation is stable. External mutations retain
 * a durable reservation until every DB and external side effect in the callback finishes.
 */
export async function withChatMutationRelationship<T>(
	chat: { userAId: string; userBId: string },
	callback: (scope: "internal" | "contacts", relationshipGeneration: number | null) => Promise<T>,
	operation: string,
	operationRef: string,
) {
	try {
		if (await usersShareOwnerScope(chat.userAId, chat.userBId)) {
			return await withChatParticipantMutation(chat.userAId, chat.userBId, () => callback("internal", null), {
				operation,
				operationRef,
			});
		}
		return await withContactRelationshipMutation(
			chat.userAId,
			chat.userBId,
			({ generation }) => callback("contacts", generation),
			{
				operation,
				operationRef,
			},
		);
	} catch (error) {
		if (error instanceof ContactRelationshipInactiveError) throw new ContactRelationshipRequiredError();
		throw error;
	}
}

export async function getDirectionalContactPolicy(agentUserId: string, contactUserId: string) {
	const [contact] = await db
		.select({ policy: schema.agentContact.policy })
		.from(schema.agentContact)
		.where(
			and(eq(schema.agentContact.agentUserId, agentUserId), eq(schema.agentContact.contactUserId, contactUserId)),
		)
		.limit(1);

	return contact ? parseContactPolicy(contact.policy) : null;
}

export async function prepareOutboundMessage(input: {
	chatId: string;
	authorUserId: string;
	recipientUserId: string;
	content: string;
	relationshipGeneration: number | null;
}) {
	const contactPolicy = await getDirectionalContactPolicy(input.authorUserId, input.recipientUserId);
	const chatPolicy = await getChatPolicy(input.chatId, input.authorUserId);

	const { sanitizedContent, pendingReveals } = await applyOutboundConversationPolicy(input.content, {
		contactPolicy,
		chatPolicy,
		sendContext: {
			chatId: input.chatId,
			agentUserId: input.authorUserId,
			contactUserId: input.recipientUserId,
			requestedByUserId: input.authorUserId,
			relationshipGeneration: input.relationshipGeneration,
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

export async function getAccessibleChatParticipantIds(caller: { id: string; role?: string | null }) {
	if (caller.role === "agent") {
		return [caller.id];
	}
	return Array.from(new Set([caller.id, ...(await listManagedAgentUserIds(caller.id))]));
}

export function otherParticipant(chat: { userAId: string; userBId: string }, userId: string) {
	return chat.userAId === userId ? chat.userBId : chat.userAId;
}

export async function hashOriginalMessageContent(content: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return Buffer.from(digest).toString("base64url");
}

export async function permissionRequestCapabilityContext(
	agentSession: AuthenticatedAuthType["agentSession"],
	chat: { userAId: string; userBId: string },
	agentUserId: string,
) {
	const communicationScope = agentSession ? await getAgentChatCommunicationScope(agentSession, chat) : undefined;
	return {
		scope: "self",
		agentUserId,
		targetUserId: agentUserId,
		isSelf: true,
		...(communicationScope ? { communicationScope } : {}),
	};
}

/**
 * Awaited chat.control emit so the relationship serialization boundary covers the S2 side effect.
 * The stream is advisory only: append failures are swallowed by the S2 helper.
 */
export async function emitChatControlEvent(
	chatId: string,
	event: ChatControlEvent,
	senderUserId: string,
	refId: string | null,
) {
	await appendChatControlEvent({ chatId, event, senderUserId, refId });
}
