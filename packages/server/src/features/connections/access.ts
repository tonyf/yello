import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/**
 * Returns whether two users are connected.
 *
 * Users are considered connected when either:
 * - they have an explicit connection row, or
 * - `activeOrganizationId` is set and both users are members of that organization.
 *
 * Organization membership is only considered for the supplied active organization.
 * If `activeOrganizationId` is null or undefined, only explicit connections count.
 */
export async function usersAreConnected(
	userId: string,
	peerUserId: string,
	activeOrganizationId?: string | null,
): Promise<boolean> {
	if (userId === peerUserId) {
		return false;
	}

	const [userAId, userBId] = userId < peerUserId ? [userId, peerUserId] : [peerUserId, userId];

	const peerMember = alias(schema.member, "peer_member");

	const [directConnection, [sharedOrganization]] = await Promise.all([
		db.query.connection.findFirst({
			where: {
				userAId: { eq: userAId },
				userBId: { eq: userBId },
			},
			columns: {
				id: true,
			},
		}),

		activeOrganizationId
			? db
					.select({
						organizationId: schema.member.organizationId,
					})
					.from(schema.member)
					.innerJoin(
						peerMember,
						and(eq(peerMember.organizationId, schema.member.organizationId), eq(peerMember.userId, peerUserId)),
					)
					.where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, activeOrganizationId)))
					.limit(1)
			: Promise.resolve([]),
	]);

	return directConnection !== undefined || sharedOrganization !== undefined;
}
