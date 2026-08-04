import { db } from "@server/db";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability } from "@server/features/auth";
import {
	assertChatMutationAllowed,
	ContactRelationshipRequiredError,
	canHumanAccessChat,
	getChatDetail,
	isChatParticipant,
	withChatMutationRelationship,
} from "@server/features/chat/access";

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
	agentId: string,
	chatId: string | null,
	operation: string,
	operationRef: string,
	callback: () => Promise<T>,
) {
	if (!chatId) return callback();
	const chat = await getChatDetail(chatId);
	if (!chat || !isChatParticipant(chat, agentId)) throw new PresenceChatUnavailableError();
	return withChatMutationRelationship(chat, callback, operation, operationRef);
}

export async function authorizePresenceRequest(
	c: { get: <K extends keyof AuthenticatedAuthType>(key: K) => AuthenticatedAuthType[K] },
	input: { agentIds: string[]; chatId?: string | null; capability: "presence:read" | "presence:write" },
): Promise<VisibilityResult> {
	const user = c.get("user");
	const agent = c.get("agent");
	const agentIds = dedupeAgentIds(input.agentIds);
	let chat: Awaited<ReturnType<typeof getChatDetail>> | null = null;

	if (input.chatId) {
		chat = await getChatDetail(input.chatId);
		if (!chat) return { ok: false, status: 404, error: "Chat not found" };
		if (input.capability === "presence:write" && (!agent || !isChatParticipant(chat, agent.id))) {
			return { ok: false, status: 403, error: "Only chat participants can publish presence for this chat" };
		}
		const accessible = agent ? isChatParticipant(chat, agent.id) : await canHumanAccessChat(user.id, chat);
		if (!accessible) return { ok: false, status: 403, error: "You do not have permission to view this chat" };
		try {
			await assertChatMutationAllowed(chat);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) {
				return { ok: false, status: 403, error: "You do not have permission to view presence for this chat" };
			}
			throw error;
		}
	}

	if (agent && !agentHasCapability(agent, input.capability, false)) {
		return { ok: false, status: 403, error: `Agent runtime requires ${input.capability}` };
	}
	if (agent && input.capability === "presence:write" && agentIds.some((id) => id !== agent.id)) {
		return { ok: false, status: 403, error: "Agent runtimes can only publish their own presence" };
	}

	const visible = new Set<string>();
	if (agent) visible.add(agent.id);
	if (chat) {
		visible.add(chat.agentAId);
		visible.add(chat.agentBId);
	}
	if (!agent && agentIds.length) {
		const managed = await db.query.agent.findMany({
			where: { userId: { eq: user.id }, id: { in: agentIds } },
			columns: { id: true },
		});
		for (const row of managed) visible.add(row.id);
	}
	if (agent && !chat) {
		await Promise.all(
			agentIds.map(async (id) => {
				if (id === agent.id) return;
				try {
					await assertChatMutationAllowed({ agentAId: agent.id, agentBId: id });
					visible.add(id);
				} catch (error) {
					if (!(error instanceof ContactRelationshipRequiredError)) throw error;
				}
			}),
		);
	}
	if (agentIds.some((id) => !visible.has(id))) {
		return { ok: false, status: 403, error: "You do not have permission to view presence for one or more users" };
	}

	return { ok: true, chat };
}

export function dedupeAgentIds(agentIds: string[]) {
	return Array.from(new Set(agentIds));
}
