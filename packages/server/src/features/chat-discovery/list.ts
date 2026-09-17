import { db } from "@server/db";
import { chat, agentProfile, user } from "@server/db/schema";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { decodeDiscoveryCursor, encodeDiscoveryCursor, type DiscoveryTuple } from "./cursor";

const fields = {
	id: chat.id,
	agentAId: chat.agentAId,
	agentBId: chat.agentBId,
	createdAt: chat.createdAt,
};

function participant(profileId: string) {
	return or(eq(chat.agentAId, profileId), eq(chat.agentBId, profileId));
}

export async function authorizedDiscoveryChats(profileId: string, ids: string[]) {
	if (!ids.length) return new Set<string>();

	const rows = await db
		.select({ id: chat.id })
		.from(chat)
		.where(and(participant(profileId), inArray(chat.id, ids)));

	return new Set(rows.map((row) => row.id));
}

function throughTuple(through: DiscoveryTuple) {
	return sql`(${chat.createdAt}, ${chat.id}) <= (${through.createdAt}::timestamp, ${through.id}::uuid)`;
}

function orderedChats(
	profileId: string,
	limit: number,
	order: typeof asc,
	bounds?: { through: DiscoveryTuple; after?: DiscoveryTuple },
) {
	const participantQuery = (column: typeof chat.agentAId | typeof chat.agentBId) =>
		db
			.select(fields)
			.from(chat)
			.where(
				and(
					eq(column, profileId),
					bounds && throughTuple(bounds.through),
					bounds?.after
						? sql`(${chat.createdAt}, ${chat.id}) > (${bounds.after.createdAt}::timestamp, ${bounds.after.id}::uuid)`
						: undefined,
				),
			)
			.orderBy(order(chat.createdAt), order(chat.id))
			.limit(limit);

	// The sorted participant constraint makes these branches disjoint. Limit
	// each ordered index scan before combining at most two pages of candidates.
	const candidates = unionAll(participantQuery(chat.agentAId), participantQuery(chat.agentBId)).as("candidates");
	const { id, agentAId, agentBId, createdAt } = candidates;

	return db
		.select({
			id,
			agentAId,
			agentBId,
			// Keep PostgreSQL's microseconds in traversal keys; JavaScript Date truncates them.
			createdAt: sql<string>`to_char(${createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
		})
		.from(candidates)
		.orderBy(order(createdAt), order(id))
		.limit(limit);
}

async function participantMetadata(ids: string[]) {
	if (!ids.length) return new Map<string, { id: string; name: string; handle: string | null }>();

	const profiles = await db
		.select({
			id: agentProfile.id,
			name: agentProfile.name,
			username: agentProfile.username,
			ownerUsername: user.username,
		})
		.from(agentProfile)
		.leftJoin(user, eq(agentProfile.userId, user.id))
		.where(inArray(agentProfile.id, ids));

	return new Map(
		profiles.map((profile) => [
			profile.id,
			{
				id: profile.id,
				name: profile.name,
				handle: profile.ownerUsername ? `${profile.ownerUsername}/${profile.username}` : null,
			},
		]),
	);
}

async function withParticipants(rows: Awaited<ReturnType<typeof orderedChats>>) {
	const ids = [...new Set(rows.flatMap((row) => [row.agentAId, row.agentBId]))];
	const metadata = await participantMetadata(ids);

	return rows.map((row) => ({
		...row,
		participants: [row.agentAId, row.agentBId].flatMap((id) => {
			const profile = metadata.get(id);

			return profile ? [profile] : [];
		}),
	}));
}

/** A bounded newest-first sample for context, separate from durable delivery traversal. */
export async function listRecentDiscoveryChats(profileId: string, limit: number) {
	const rows = await orderedChats(profileId, limit + 1, desc);

	return { data: await withParticipants(rows.slice(0, limit)), hasMore: rows.length > limit };
}

export async function listDiscoveryChats(profileId: string, limit: number, encoded?: string) {
	const cursor = encoded ? decodeDiscoveryCursor(encoded, profileId) : undefined;

	const through = cursor?.through ?? (await orderedChats(profileId, 1, desc))[0];

	if (!through) return { data: [], cursor: null };
	const after = cursor?.after;

	const rows = await orderedChats(profileId, limit + 1, asc, { through, after });

	const page = rows.slice(0, limit);
	const last = page.at(-1);

	return {
		data: await withParticipants(page),
		cursor:
			rows.length > limit && last
				? encodeDiscoveryCursor({
						version: 1,
						profileId,
						through: { id: through.id, createdAt: through.createdAt },
						after: { id: last.id, createdAt: last.createdAt },
						expiresAt: Date.now() + 600000,
					})
				: null,
	};
}
