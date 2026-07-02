import { inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";

/**
 * @deprecated Use `resolveAgentOwnersMap` from `@/lib/agent-ownership` for the
 * canonical user-or-organization owner shape.
 *
 * Resolve owner card info for a set of agent user IDs.
 * Returns a map: agentUserId -> { name, email, image }.
 */
export async function resolveAgentOwners(agentUserIds: string[]) {
	const ownerMap: Record<string, { name: string; email: string; image: string | null }> = {};
	const uniqueAgentUserIds = Array.from(new Set(agentUserIds));
	if (uniqueAgentUserIds.length === 0) return ownerMap;

	const ownershipRows = await db
		.select({
			agentUserId: schema.agentOwnership.agentUserId,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(inArray(schema.agentOwnership.agentUserId, uniqueAgentUserIds));

	const userIds = Array.from(
		new Set(
			ownershipRows
				.filter((row) => row.ownerType === "user" && row.ownerUserId)
				.map((row) => row.ownerUserId as string),
		),
	);
	const orgIds = Array.from(
		new Set(
			ownershipRows
				.filter((row) => row.ownerType === "organization" && row.ownerOrgId)
				.map((row) => row.ownerOrgId as string),
		),
	);

	const userRows =
		userIds.length > 0
			? await db
					.select({
						userId: schema.user.id,
						name: schema.user.name,
						email: schema.user.email,
						image: schema.user.image,
					})
					.from(schema.user)
					.where(inArray(schema.user.id, userIds))
			: [];
	const orgRows =
		orgIds.length > 0
			? await db
					.select({
						orgId: schema.organization.id,
						name: schema.organization.name,
						logo: schema.organization.logo,
					})
					.from(schema.organization)
					.where(inArray(schema.organization.id, orgIds))
			: [];

	const usersById = new Map(
		userRows.map((row) => [row.userId, { name: row.name, email: row.email, image: row.image }]),
	);
	const orgsById = new Map(orgRows.map((row) => [row.orgId, { name: row.name, email: "", image: row.logo }]));

	for (const row of ownershipRows) {
		const owner =
			row.ownerType === "user"
				? row.ownerUserId
					? usersById.get(row.ownerUserId)
					: null
				: row.ownerOrgId
					? orgsById.get(row.ownerOrgId)
					: null;
		if (owner) {
			ownerMap[row.agentUserId] = owner;
		}
	}

	return ownerMap;
}
