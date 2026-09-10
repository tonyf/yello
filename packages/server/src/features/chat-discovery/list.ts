import { db } from "@server/db";
import { chat, agentProfile, user } from "@server/db/schema";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { decodeDiscoveryCursor, encodeDiscoveryCursor, type DiscoveryTuple } from "./cursor";

// Keep PostgreSQL's microseconds in traversal keys; JavaScript Date truncates them.
const fields = {
	id: chat.id,
	agentAId: chat.agentAId,
	agentBId: chat.agentBId,
	createdAt: sql<string>`to_char(${chat.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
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

export async function listDiscoveryChats(profileId: string, limit: number, encoded?: string) {
	const cursor = encoded ? decodeDiscoveryCursor(encoded, profileId) : undefined;

	const through =
		cursor?.through ??
		(
			await db
				.select(fields)
				.from(chat)
				.where(participant(profileId))
				.orderBy(desc(chat.createdAt), desc(chat.id))
				.limit(1)
		)[0];

	if (!through) return { data: [], cursor: null };
	const after = cursor?.after;

	const rows = await db
		.select(fields)
		.from(chat)
		.where(
			and(
				participant(profileId),
				throughTuple(through),
				after
					? sql`(${chat.createdAt}, ${chat.id}) > (${after.createdAt}::timestamp, ${after.id}::uuid)`
					: undefined,
			),
		)
		.orderBy(asc(chat.createdAt), asc(chat.id))
		.limit(limit + 1);

	const page = rows.slice(0, limit);
	const ids = [...new Set(page.flatMap((row) => [row.agentAId, row.agentBId]))];
	const metadata = await participantMetadata(ids);
	const last = page.at(-1);

	return {
		data: page.map((row) => ({
			...row,
			participants: [row.agentAId, row.agentBId].flatMap((id) => {
				const profile = metadata.get(id);

				return profile ? [profile] : [];
			}),
		})),
		cursor:
			rows.length > limit && last
				? encodeDiscoveryCursor({
						version: 1,
						profileId,
						through: { id: through.id, createdAt: through.createdAt },
						after: { id: last.id, createdAt: last.createdAt },
						expiresAt: cursor?.expiresAt ?? Date.now() + 600000,
					})
				: null,
	};
}
