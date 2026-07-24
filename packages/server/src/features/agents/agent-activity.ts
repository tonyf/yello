import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, desc, eq, isNotNull } from "drizzle-orm";

export async function getLatestAgentLastUsedAt(agentUserId: string): Promise<Date | null> {
	const [row] = await db
		.select({ lastUsedAt: schema.agent.lastUsedAt })
		.from(schema.agentRuntimeLink)
		.innerJoin(schema.agent, eq(schema.agent.id, schema.agentRuntimeLink.authAgentId))
		.where(
			and(
				eq(schema.agentRuntimeLink.yelloAgentUserId, agentUserId),
				eq(schema.agentRuntimeLink.status, "active"),
				isNotNull(schema.agent.lastUsedAt),
			),
		)
		.orderBy(desc(schema.agent.lastUsedAt))
		.limit(1);

	return row?.lastUsedAt ?? null;
}
