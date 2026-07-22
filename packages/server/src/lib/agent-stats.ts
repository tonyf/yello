import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getLatestAgentLastUsedAt } from "@/lib/agent-activity";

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
