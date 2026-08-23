import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { ConnectionTransaction } from "@server/features/connections/lifecycle";
import { parseConnectionPolicy } from "@server/features/connections/policy";
import { and, eq, inArray } from "drizzle-orm";

export async function getDirectionalConnectionPolicy(agentId: string, peerAgentId: string, tx?: ConnectionTransaction) {
	const executor = tx ?? db;
	const agents = await executor
		.select({ id: schema.agent.id, userId: schema.agent.userId })
		.from(schema.agent)
		.where(inArray(schema.agent.id, [agentId, peerAgentId]));

	const sender = agents.find((agent) => agent.id === agentId);
	const peer = agents.find((agent) => agent.id === peerAgentId);
	if (!sender?.userId || !peer?.userId || sender.userId === peer.userId) return null;

	const [preference] = await executor
		.select({ policy: schema.connectionPreference.policy })
		.from(schema.connectionPreference)
		.where(
			and(
				eq(schema.connectionPreference.userId, sender.userId),
				eq(schema.connectionPreference.peerUserId, peer.userId),
			),
		)
		.limit(1);
	return preference ? parseConnectionPolicy(preference.policy) : null;
}
