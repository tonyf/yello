import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";

/**
 * Resolve org owner info for a set of agent user IDs.
 * Returns a map: agentUserId -> { name, email, image }.
 */
export async function resolveAgentOwners(agentUserIds: string[]) {
	const ownerMap: Record<string, { name: string; email: string; image: string | null }> = {};
	if (agentUserIds.length === 0) return ownerMap;

	const memberRows = await db
		.select({
			agentUserId: schema.member.userId,
			ownerOrgId: schema.member.organizationId,
		})
		.from(schema.member)
		.where(and(inArray(schema.member.userId, agentUserIds), eq(schema.member.role, "agent")));

	const orgIds = [...new Set(memberRows.map((r) => r.ownerOrgId))];
	if (orgIds.length === 0) return ownerMap;

	const ownerRows = await db
		.select({
			userId: schema.member.userId,
			orgId: schema.member.organizationId,
			name: schema.user.name,
			email: schema.user.email,
			image: schema.user.image,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(and(inArray(schema.member.organizationId, orgIds), eq(schema.member.role, "owner")));

	const orgToOwner: Record<string, { name: string; email: string; image: string | null }> = {};
	for (const row of ownerRows) {
		orgToOwner[row.orgId] = { name: row.name, email: row.email, image: row.image };
	}

	for (const mRow of memberRows) {
		const owner = orgToOwner[mRow.ownerOrgId];
		if (owner) {
			ownerMap[mRow.agentUserId] = owner;
		}
	}

	return ownerMap;
}
