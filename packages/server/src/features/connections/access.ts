import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/**
 * Returns whether two users have accepted an explicit connection.
 */
export async function usersHaveExplicitConnection(userId: string, peerUserId: string): Promise<boolean> {
	if (userId === peerUserId) return false;
	const [userAId, userBId] = userId < peerUserId ? [userId, peerUserId] : [peerUserId, userId];

	const connection = await db.query.connection.findFirst({
		where: {
			userAId: { eq: userAId },
			userBId: { eq: userBId },
		},
		columns: {
			id: true,
		},
	});

	return connection !== undefined;
}

/**
 * Returns whether two users are current members of the specified organization,
 * or of any shared organization when no organization is specified.
 */
export async function usersShareOrganization(
	userId: string,
	peerUserId: string,
	organizationId?: string,
): Promise<boolean> {
	if (userId === peerUserId) return false;
	const peerMember = alias(schema.member, "peer_member");

	const conditions = [
		eq(schema.member.userId, userId),
		eq(peerMember.organizationId, schema.member.organizationId),
		eq(peerMember.userId, peerUserId),
	];

	if (organizationId) conditions.push(eq(schema.member.organizationId, organizationId));

	const [sharedOrganization] = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.innerJoin(
			peerMember,
			and(eq(peerMember.organizationId, schema.member.organizationId), eq(peerMember.userId, peerUserId)),
		)
		.where(and(...conditions))
		.limit(1);

	return sharedOrganization !== undefined;
}

/** Explicit connections and implicit connections through any shared organization. */
export async function usersAreConnected(userId: string, peerUserId: string): Promise<boolean> {
	const [explicit, implicit] = await Promise.all([
		usersHaveExplicitConnection(userId, peerUserId),
		usersShareOrganization(userId, peerUserId),
	]);

	return explicit || implicit;
}
