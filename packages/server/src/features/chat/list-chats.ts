import { db } from "@server/db";

type ListAccessibleChatsOptions = {
	userId: string;
	agentId?: string;
	swarmId?: string;
	page: number;
	pageSize: number;
};

/**
 * List chats visible to a caller, optionally scoped to a swarm's current or
 * historical membership. Chats do not belong to swarms, so the same chat can
 * appear for every swarm in which both participants have held membership.
 */
export function listAccessibleChats({ userId, agentId, swarmId, page, pageSize }: ListAccessibleChatsOptions) {
	return db.query.chat.findMany({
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
}
