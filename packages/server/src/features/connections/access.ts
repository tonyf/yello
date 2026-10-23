import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/**
 * Serializes writes that decide whether a pair is connected: filing a request, accepting one, and
 * accepting a connect link. Each takes this lock first in its transaction, so none of them acts on a
 * connection or pending request another is about to create, and their row locks can't deadlock.
 */
export async function lockConnectionPair(tx: Pick<typeof db, "execute">, userId: string, peerUserId: string) {
	const [userAId, userBId] = userId < peerUserId ? [userId, peerUserId] : [peerUserId, userId];

	await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`connection-pair:${userAId}:${userBId}`}, 0))`);
}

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
/**
 * Passing a transaction locks the shared membership rows until it commits, so a removal from that
 * organization waits for the caller's decision instead of landing in the middle of it.
 */
export async function usersShareOrganization(
	userId: string,
	peerUserId: string,
	organizationId?: string,
	tx?: Pick<typeof db, "select">,
): Promise<boolean> {
	if (userId === peerUserId) return false;
	const peerMember = alias(schema.member, "peer_member");

	const conditions = [
		eq(schema.member.userId, userId),
		eq(peerMember.organizationId, schema.member.organizationId),
		eq(peerMember.userId, peerUserId),
	];

	if (organizationId) conditions.push(eq(schema.member.organizationId, organizationId));

	const query = (tx ?? db)
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.innerJoin(
			peerMember,
			and(eq(peerMember.organizationId, schema.member.organizationId), eq(peerMember.userId, peerUserId)),
		)
		.where(and(...conditions))
		.limit(1);

	const [sharedOrganization] = tx ? await query.for("share") : await query;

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
