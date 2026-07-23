import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";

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

export async function listAgentUserRows(agentUserIds: string[]) {
	const uniqueIds = Array.from(new Set(agentUserIds));
	if (uniqueIds.length === 0) {
		return [];
	}

	return db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			description: schema.user.agentDescription,
			agentInternalDescription: schema.user.agentInternalDescription,
			image: schema.user.image,
			isPublic: schema.user.isPublic,
			agentAuthId: schema.user.agentAuthId,
			createdAt: schema.user.createdAt,
			teamId: schema.agentOwnership.teamId,
		})
		.from(schema.user)
		.leftJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.where(
			and(
				eq(schema.user.role, "agent"),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
				inArray(schema.user.id, uniqueIds),
			),
		)
		.orderBy(asc(schema.user.createdAt), asc(schema.user.id));
}

export async function createAgentUser(input: {
	agentAuthId: string;
	agentName: string;
	callerUserId: string;
	database?: Pick<typeof db, "insert">;
	description?: string;
	internalDescription?: string;
	isPublic?: boolean;
	owner: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string | undefined };
	username: string;
}) {
	const database = input.database ?? db;
	const userId = crypto.randomUUID();
	const now = new Date();

	await database.insert(schema.user).values({
		id: userId,
		name: input.agentName,
		email: `${input.agentAuthId}@agents.yello.dev`,
		emailVerified: true,
		role: "agent",
		agentAuthId: input.agentAuthId,
		agentDescription: input.description ?? null,
		agentInternalDescription: input.internalDescription ?? null,
		username: input.username,
		isPublic: input.isPublic ?? false,
		createdAt: now,
		updatedAt: now,
	});

	await database.insert(schema.agentOwnership).values({
		id: crypto.randomUUID(),
		agentUserId: userId,
		ownerType: input.owner.type,
		ownerUserId: input.owner.type === "user" ? input.callerUserId : null,
		ownerOrgId: input.owner.type === "organization" ? input.owner.organizationId : null,
		teamId: input.owner.type === "organization" ? (input.owner.teamId ?? null) : null,
		createdByUserId: input.callerUserId,
		createdAt: now,
		updatedAt: now,
	});

	return userId;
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
