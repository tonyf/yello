import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";

/** Agents are owned by exactly one user (`agent.userId`); unclaimed agents have none. */
export type AgentOwner = {
	type: "user";
	userId: string;
	name: string;
	username: string | null;
	image: string | null;
	handle: string | null;
};

export async function resolveAgentOwner(agentId: string): Promise<AgentOwner | null> {
	const [row] = await db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			image: schema.user.image,
		})
		.from(schema.agentProfile)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentProfile.userId))
		.where(eq(schema.agentProfile.id, agentId))
		.limit(1);

	if (!row) return null;

	return { type: "user", ...row, handle: row.username };
}
