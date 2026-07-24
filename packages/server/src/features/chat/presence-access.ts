import { listManagedAgentUserIds } from "@server/features/agents/agent-ownership";
import { type AuthenticatedAuthType, agentSessionHasCapability } from "@server/features/auth/auth";
import {
	assertChatMutationAllowed,
	ContactRelationshipRequiredError,
	canAccessChat,
	capabilityError,
	getAgentChatCommunicationScope,
	getChatDetail,
	isChatParticipant,
	withChatMutationRelationship,
} from "@server/features/chat/chats";
import type { PresenceKind } from "@server/features/chat/presence";

type VisibilityResult =
	| { ok: true; chat: Awaited<ReturnType<typeof getChatDetail>> | null }
	| { ok: false; status: 403 | 404; error: string };

export class PresenceChatUnavailableError extends Error {
	constructor() {
		super("Presence chat context is no longer available");
		this.name = "PresenceChatUnavailableError";
	}
}

export async function withLeaseChatMutation<T>(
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

export function derivePresenceKind(c: {
	get: (key: "user" | "agentSession") => AuthenticatedAuthType["user"] | AuthenticatedAuthType["agentSession"];
}): PresenceKind {
	const user = c.get("user") as AuthenticatedAuthType["user"];
	return c.get("agentSession") || user.role === "agent" ? "agent" : "web";
}

export async function authorizePresenceRequest(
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

export function dedupeUserIds(userIds: string[]) {
	return Array.from(new Set(userIds));
}
