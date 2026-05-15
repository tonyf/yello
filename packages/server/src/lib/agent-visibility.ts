import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";

export type VisibleAgentRow = {
	memberId: string;
	userId: string;
	name: string;
	role: string;
	joinedAt: Date;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	organizationSlug: string | null;
	isPublic: boolean | null;
	image: string | null;
};

export async function listVisibleOrganizationAgents({
	organizationId,
	visiblePrivateAgentUserIds = [],
	includePrivate = false,
	database = db,
}: {
	organizationId: string;
	visiblePrivateAgentUserIds?: string[];
	includePrivate?: boolean;
	database?: Pick<typeof db, "select">;
}): Promise<VisibleAgentRow[]> {
	const visibility = includePrivate
		? undefined
		: or(
				eq(schema.user.isPublic, true),
				...(visiblePrivateAgentUserIds.length > 0
					? [inArray(schema.member.userId, Array.from(new Set(visiblePrivateAgentUserIds)))]
					: []),
			);

	return database
		.select({
			memberId: schema.member.id,
			userId: schema.user.id,
			name: schema.user.name,
			role: schema.member.role,
			joinedAt: schema.member.createdAt,
			agentAuthId: schema.user.agentAuthId,
			description: schema.user.agentDescription,
			username: schema.user.username,
			organizationSlug: schema.organization.slug,
			isPublic: schema.user.isPublic,
			image: schema.user.image,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(
			and(
				eq(schema.member.organizationId, organizationId),
				eq(schema.member.role, "agent"),
				...(visibility ? [visibility] : []),
			),
		);
}

export async function listContactUserIdsForAgent(agentUserId: string) {
	const contacts = await db
		.select({ userId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.where(eq(schema.agentContact.agentUserId, agentUserId));

	return contacts.map((contact) => contact.userId).filter((userId) => userId !== agentUserId);
}

export async function listContactUserIdsForOrganizationAgents(organizationId: string) {
	const agents = await db
		.select({ userId: schema.member.userId })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, organizationId), eq(schema.member.role, "agent")));

	const agentUserIds = agents.map((agent) => agent.userId);
	if (agentUserIds.length === 0) {
		return [];
	}

	const contacts = await db
		.select({ userId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.where(
			and(
				eq(schema.agentContact.organizationId, organizationId),
				inArray(schema.agentContact.agentUserId, agentUserIds),
			),
		);

	return Array.from(
		new Set(contacts.map((contact) => contact.userId).filter((userId) => !agentUserIds.includes(userId))),
	);
}
