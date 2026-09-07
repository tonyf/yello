import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, inArray } from "drizzle-orm";
import { canAgentsInteract, connectionKey, type VisibilityContext, type VisibleAgent } from "./visibility";

export async function loadVisibilityContext(
	userIds: readonly string[],
	database: typeof db | DbTransaction = db,
): Promise<VisibilityContext> {
	const ids = [...new Set(userIds)];
	const organizationIdsByUserId = new Map<string, Set<string>>();
	if (ids.length < 2) return { connectionPairs: new Set(), organizationIdsByUserId };

	const [connections, memberships] = await Promise.all([
		database
			.select({ userAId: schema.connection.userAId, userBId: schema.connection.userBId })
			.from(schema.connection)
			.where(and(inArray(schema.connection.userAId, ids), inArray(schema.connection.userBId, ids))),
		database
			.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
			.from(schema.member)
			.where(inArray(schema.member.userId, ids)),
	]);
	for (const membership of memberships) {
		const organizations = organizationIdsByUserId.get(membership.userId) ?? new Set<string>();
		organizations.add(membership.organizationId);
		organizationIdsByUserId.set(membership.userId, organizations);
	}
	return {
		connectionPairs: new Set(connections.map(({ userAId, userBId }) => connectionKey(userAId, userBId))),
		organizationIdsByUserId,
	};
}

export async function canAgentsInteractWithRelationships(
	agentA: VisibleAgent,
	agentB: VisibleAgent,
	database: typeof db | DbTransaction = db,
): Promise<boolean> {
	const context = await loadVisibilityContext([agentA.userId, agentB.userId], database);
	return canAgentsInteract(context, agentA, agentB);
}
