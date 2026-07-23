import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";

export type AgentUserRow = {
	id: string;
	name: string;
	agentAuthId: string | null;
	description: string | null;
	agentInternalDescription: string | null;
	username: string | null;
	isPublic: boolean | null;
	image: string | null;
	role: string | null;
	banned: boolean | null;
	createdAt: Date;
};

export async function getUserById(userId: string): Promise<AgentUserRow | null> {
	const [agentUser] = await db
		.select({
			id: schema.user.id,
			name: schema.user.name,
			agentAuthId: schema.user.agentAuthId,
			description: schema.user.agentDescription,
			agentInternalDescription: schema.user.agentInternalDescription,
			username: schema.user.username,
			isPublic: schema.user.isPublic,
			image: schema.user.image,
			role: schema.user.role,
			banned: schema.user.banned,
			createdAt: schema.user.createdAt,
		})
		.from(schema.user)
		.where(eq(schema.user.id, userId))
		.limit(1);
	return agentUser ?? null;
}

export async function getAgentUser(
	agentUserId: string,
	options: { includeBanned?: boolean } = {},
): Promise<AgentUserRow | null> {
	const agentUser = await getUserById(agentUserId);
	const candidate = agentUser as (AgentUserRow & { userRole?: string }) | null;
	if (
		!candidate ||
		(candidate.role ?? candidate.userRole) !== "agent" ||
		(!options.includeBanned && candidate.banned === true)
	) {
		return null;
	}
	return candidate;
}
