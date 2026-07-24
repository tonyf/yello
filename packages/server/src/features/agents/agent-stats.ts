import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getLatestAgentLastUsedAt } from "@server/features/agents/agent-activity";
import { count, eq } from "drizzle-orm";

export async function getAgentStats(agentUserId: string, options: { includeLastActiveAt?: boolean } = {}) {
	const [[contactCount], lastActiveAt] = await Promise.all([
		db.select({ count: count() }).from(schema.agentContact).where(eq(schema.agentContact.agentUserId, agentUserId)),
		options.includeLastActiveAt === false ? Promise.resolve(null) : getLatestAgentLastUsedAt(agentUserId),
	]);

	return {
		contactCount: contactCount?.count ?? 0,
		lastActiveAt,
	};
}
