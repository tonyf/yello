import { db } from "@server/db";
import { composeAgentHandle } from "@server/protocol/username";

type ListAccessibleChatsOptions = {
	userId: string;
	agentId?: string;
	swarmId?: string;
	page: number;
	pageSize: number;
};

export const chatAgentQuery = {
	columns: {
		id: true,
		name: true,
		username: true,
		image: true,
		userId: true,
	},
	with: { user: { columns: { id: true, username: true } } },
} as const;

type ChatAgentRecord = {
	id: string;
	name: string;
	username: string;
	image: string | null;
	userId: string;
	user: { id: string; username: string | null } | null;
};

function chatAgentView({ user, userId, ...agent }: ChatAgentRecord) {
	return { ...agent, handle: composeAgentHandle(user, agent.username, userId) };
}

type ChatRecord = {
	id: string;
	agentAId: string;
	agentBId: string;
	createdAt: Date;
	agentA: ChatAgentRecord;
	agentB: ChatAgentRecord;
};

export function chatView(chat: ChatRecord) {
	return {
		id: chat.id,
		agentAId: chat.agentAId,
		agentBId: chat.agentBId,
		createdAt: chat.createdAt,
		agentA: chatAgentView(chat.agentA),
		agentB: chatAgentView(chat.agentB),
	};
}

/**
 * List chats visible to a caller, optionally scoped to a swarm's current or
 * historical membership. Chats do not belong to swarms, so the same chat can
 * appear for every swarm in which both participants have held membership.
 */
export async function listAccessibleChats({ userId, agentId, swarmId, page, pageSize }: ListAccessibleChatsOptions) {
	const rows = await db.query.chat.findMany({
		with: {
			agentA: chatAgentQuery,
			agentB: chatAgentQuery,
		},
		where: {
			OR: agentId
				? [{ agentAId: { eq: agentId } }, { agentBId: { eq: agentId } }]
				: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }],
			...(swarmId
				? {
						agentA: { swarmMemberships: { swarmId: { eq: swarmId } } },
						agentB: { swarmMemberships: { swarmId: { eq: swarmId } } },
					}
				: {}),
		},
		orderBy: {
			createdAt: "desc",
		},
		offset: (page - 1) * pageSize,
		limit: pageSize + 1,
	});
	return rows.map(chatView);
}
