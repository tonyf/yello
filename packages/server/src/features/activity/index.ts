import { db } from "@server/db";
import * as s from "@server/db/schema";
import { authorizedViewerChats } from "@server/features/chat/viewer-cursors";
import { boardAccess } from "@server/features/swarms/board";
import { withDeadline } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import type { ActivityEntry, ActivityResponse } from "@server/schemas/activity";
import { and, arrayContains, desc, eq, lte, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import pMap from "p-map";
import { readChatActivity, type ActivitySourceResult } from "./chat-history";
import {
	comparePositions,
	decodeActivityCursor,
	encodeActivityCursor,
	entryPosition,
	type ActivityPosition,
} from "./cursor";
import { DroppedChatHistoryError } from "./retained-history";

function pageBoundary(at: SQL, key: SQL, to: string, before?: ActivityPosition) {
	return before ? sql`(${at}, ${key}) < (${before.at}::timestamp, ${before.key})` : lte(at, new Date(to));
}

async function readBoardActivity(
	swarmId: string,
	userId: string,
	to: string,
	before: ActivityPosition | undefined,
	limit: number,
): Promise<ActivitySourceResult> {
	return db.transaction(async (tx) => {
		const access = await boardAccess(tx, swarmId, { userId, agentId: null });

		const at = sql`date_trunc('milliseconds', ${s.swarmPost.createdAt})`;
		const key = sql`'post:' || ${s.swarmPost.id}::text`;

		const posts = await tx
			.select()
			.from(s.swarmPost)
			.where(
				and(
					eq(s.swarmPost.swarmId, swarmId),
					arrayContains(s.swarmPost.audience, [userId]),
					pageBoundary(at, key, to, before),
				),
			)
			.orderBy(desc(at), desc(s.swarmPost.id))
			.limit(limit);

		const rootIds = [...new Set(posts.flatMap((post) => (post.parentId ? [post.parentId] : [])))];

		const roots = rootIds.length
			? await tx
					.select()
					.from(s.swarmPost)
					.where(
						and(
							eq(s.swarmPost.swarmId, swarmId),
							arrayContains(s.swarmPost.audience, [userId]),
							inArray(s.swarmPost.id, rootIds),
						),
					)
			: [];

		const project = (post: typeof s.swarmPost.$inferSelect): ActivityEntry => ({
			id: post.id,
			occurredAt: post.createdAt.toISOString(),
			kind: post.parentId ? "reply" : "post",
			parentId: post.parentId,
			source: { id: swarmId, kind: "swarm", name: access.swarm.name },
			from: {
				id: post.authorAgentId ?? post.authorUserId,
				name: post.author,
				image: null,
				kind: post.authorAgentId ? "agent" : "person",
			},
			to: { id: swarmId, name: access.swarm.name, image: null, kind: "swarm" },
			preview: post.body.slice(0, 500),
			truncated: post.body.length > 500,
		});

		return {
			limited: posts.length === limit,
			entries: posts.map(project),
			threadRoots: roots.map(project),
		};
	});
}

/** Only the sender's owner can review a request; retain resolved outcomes in the feed. */
async function sharingRequests(
	userId: string,
	to: string,
	before: ActivityPosition | undefined,
	limit: number,
	dropped: Set<string>,
) {
	const observedAt = new Date(to);
	const expiredAt = sql`case when ${s.chatPermissionRequest.expiresAt} <= ${to}::timestamp then ${s.chatPermissionRequest.expiresAt} end`;
	const at = sql`date_trunc('milliseconds', coalesce(${s.chatPermissionRequest.approvedAt}, ${s.chatPermissionRequest.deniedAt}, ${expiredAt}, ${s.chatPermissionRequest.createdAt}))`;
	const key = sql`'request:' || ${s.chatPermissionRequest.id}::text`;

	const requests = await db
		.select({
			id: s.chatPermissionRequest.id,
			chatId: s.chatPermissionRequest.chatId,
			fromAgentId: s.chatPermissionRequest.fromAgentId,
			toAgentId: s.chatPermissionRequest.toAgentId,
			category: s.chatPermissionRequest.category,
			preview: s.chatPermissionRequest.preview,
			context: s.chatPermissionRequest.context,
			status: s.chatPermissionRequest.status,
			createdAt: s.chatPermissionRequest.createdAt,
			approvedAt: s.chatPermissionRequest.approvedAt,
			deniedAt: s.chatPermissionRequest.deniedAt,
			expiresAt: s.chatPermissionRequest.expiresAt,
		})
		.from(s.chatPermissionRequest)
		.innerJoin(s.agentProfile, eq(s.agentProfile.id, s.chatPermissionRequest.fromAgentId))
		.where(
			and(
				eq(s.agentProfile.userId, userId),
				pageBoundary(at, key, to, before),
				dropped.size ? notInArray(s.chatPermissionRequest.chatId, [...dropped]) : undefined,
			),
		)
		.orderBy(desc(at), desc(s.chatPermissionRequest.id))
		.limit(limit);

	const identities = await participantDirectory(requests.flatMap((r) => [r.fromAgentId, r.toAgentId]));

	const allowed = new Set(
		(
			await authorizedViewerChats(
				userId,
				requests.map((r) => r.chatId),
			)
		).map((c) => c.id),
	);

	const senderIds = [...new Set(requests.map((request) => request.fromAgentId))];

	const owned = senderIds.length
		? await db
				.select({ id: s.agentProfile.id })
				.from(s.agentProfile)
				.where(and(inArray(s.agentProfile.id, senderIds), eq(s.agentProfile.userId, userId)))
		: [];

	const ownedIds = new Set(owned.map((agent) => agent.id));
	const visible = requests.filter((request) => allowed.has(request.chatId) && ownedIds.has(request.fromAgentId));

	const grants = visible.length
		? await db
				.select({ id: s.chatShareGrant.id, requestId: s.chatPermissionRequest.id })
				.from(s.chatPermissionRequest)
				.innerJoin(
					s.chatShareGrant,
					and(
						eq(s.chatShareGrant.chatId, s.chatPermissionRequest.chatId),
						eq(s.chatShareGrant.fromAgentId, s.chatPermissionRequest.fromAgentId),
						eq(s.chatShareGrant.toAgentId, s.chatPermissionRequest.toAgentId),
						eq(s.chatShareGrant.category, s.chatPermissionRequest.category),
						eq(s.chatShareGrant.valueHash, s.chatPermissionRequest.valueHash),
					),
				)
				.where(
					inArray(
						s.chatPermissionRequest.id,
						visible.map((request) => request.id),
					),
				)
		: [];

	const grantIds = new Map(grants.map((grant) => [grant.requestId, grant.id]));

	return {
		requests: visible.flatMap((r) => {
			const sender = identities.get(r.fromAgentId),
				recipient = identities.get(r.toAgentId);

			if (!sender || !recipient) return [];
			const expiredAt = r.expiresAt && r.expiresAt <= observedAt ? r.expiresAt : null;

			return [
				{
					id: r.id,
					chatId: r.chatId,
					agentName: sender.name,
					category: r.category,
					createdAt: r.createdAt.toISOString(),
					from: sender,
					to: recipient,
					preview: r.preview,
					context: r.context,
					status: r.approvedAt
						? ("approved" as const)
						: r.deniedAt
							? ("denied" as const)
							: expiredAt
								? ("expired" as const)
								: ("pending" as const),
					grantId: r.status === "approved" ? (grantIds.get(r.id) ?? null) : null,
					decidedAt: (r.approvedAt ?? r.deniedAt ?? expiredAt)?.toISOString() ?? null,
				},
			];
		}),
		hasMore: requests.length === limit,
	};
}

async function participantDirectory(ids: string[]) {
	const unique = [...new Set(ids)];

	if (!unique.length) return new Map<string, ActivityEntry["from"]>();

	const rows = await db
		.select({
			id: s.agentProfile.id,
			name: s.agentProfile.name,
			image: s.agentProfile.image,
			username: s.agentProfile.username,
			ownerHandle: s.user.username,
		})
		.from(s.agentProfile)
		.innerJoin(s.user, eq(s.user.id, s.agentProfile.userId))
		.where(inArray(s.agentProfile.id, unique));

	return new Map(rows.map((row) => [row.id, { ...row, kind: "agent" as const }]));
}

/** A chronological page over all currently authorized sources, with a stable timestamp/key boundary. */
export async function viewerActivity(
	userId: string,
	query: { cursor?: string; limit: number },
	signal: AbortSignal,
	onlyChats = false,
): Promise<ActivityResponse> {
	const to = new Date().toISOString();
	const before = query.cursor ? decodeActivityCursor(query.cursor, userId) : undefined;
	const readLimit = query.limit + 1;

	const [chats, swarms] = await Promise.all([
		db.query.chat.findMany({
			where: { OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }] },
			columns: { id: true, storage: true },
			with: {
				agentA: { columns: { id: true, name: true, image: true } },
				agentB: { columns: { id: true, name: true, image: true } },
			},
			orderBy: { createdAt: "desc", id: "desc" },
		}),
		onlyChats
			? Promise.resolve([])
			: db.query.swarm.findMany({
					where: {
						OR: [
							{ ownerUserId: { eq: userId } },
							{ members: { status: { eq: "active" }, agent: { userId: { eq: userId } } } },
						],
					},
					columns: { id: true },
					orderBy: { createdAt: "desc", id: "desc" },
				}),
	]);

	const sources = [
		...chats.map((chat) => ({
			id: chat.id,
			kind: "chat" as const,
			read: (signal: AbortSignal) => readChatActivity(chat, to, before, readLimit, signal),
		})),
		...swarms.map((swarm) => ({
			id: swarm.id,
			kind: "swarm" as const,
			read: () => readBoardActivity(swarm.id, userId, to, before, readLimit),
		})),
	];

	const { results, revoked, dropped } = await readSources(sources, signal);

	// Chat ownership may change while stream I/O is running. Match the existing viewer cursor boundary.
	const authorized = await authorizedViewerChats(
		userId,
		chats.map((chat) => chat.id),
	);

	await recheckBoards(userId, sources, results, revoked, signal);
	const allowed = new Set(authorized.filter((chat) => !dropped.has(chat.id)).map((chat) => chat.id));
	const { entries, unavailableSources } = collectActivity(sources, results, revoked, allowed);

	// Advancing past an unread source would permanently skip its older records.
	if (unavailableSources)
		throw new HTTPException(503, { message: "Activity history could not be read. Please retry." });

	const attention = onlyChats
		? { requests: [], hasMore: false }
		: await sharingRequests(userId, to, before, readLimit, dropped);

	const { visibleEntries, requests, nextCursor, oldestAt } = activityPage(
		userId,
		entries,
		attention,
		results,
		query.limit,
	);

	const parentIds = new Set(visibleEntries.flatMap((entry) => (entry.parentId ? [entry.parentId] : [])));

	const threadRoots = [...results.values()].flatMap((result) =>
		(result.threadRoots ?? []).filter((root) => parentIds.has(root.id)),
	);

	await enrichParticipants([...visibleEntries, ...threadRoots]);

	const ownedAgents = await db.query.agentProfile.findMany({
		where: { userId: { eq: userId } },
		columns: { id: true },
	});

	return {
		from: oldestAt ?? to,
		to,
		nextCursor,
		ownedAgentIds: ownedAgents.map((agent) => agent.id),
		authorizedSources: sources.flatMap(({ id, kind }) =>
			!revoked.has(id) && (kind !== "chat" || allowed.has(id)) ? [{ id, kind }] : [],
		),
		entries: visibleEntries,
		threadRoots,
		coverage: {
			limitedSources: 0,
			unavailableSources: 0,
			sourceLimitReached: false,
			omittedEntries: false,
		},
		attention: { requests, hasMore: false },
	};
}

function activityPage(
	userId: string,
	entries: ActivityEntry[],
	attention: ActivityResponse["attention"],
	results: Map<string, ActivitySourceResult>,
	limit: number,
) {
	const timeline = [
		...entries.map((entry) => ({ ...entryPosition(entry), entry })),
		...attention.requests.map((request) => ({
			at: request.decidedAt ?? request.createdAt,
			key: `request:${request.id}`,
			request,
		})),
	].sort(comparePositions);

	const page = timeline.slice(0, limit);
	const visibleEntries = page.flatMap((item) => ("entry" in item ? [item.entry] : []));
	const requests = page.flatMap((item) => ("request" in item ? [item.request] : []));

	const hasMore =
		timeline.length > limit || attention.hasMore || [...results.values()].some((result) => result.limited);

	const last = page.at(-1);
	const nextCursor = hasMore && last ? encodeActivityCursor(userId, { at: last.at, key: last.key }) : null;

	return { visibleEntries, requests, nextCursor, oldestAt: last?.at };
}

type ActivitySource = {
	id: string;
	kind: "chat" | "swarm";
	read: (signal: AbortSignal) => Promise<ActivitySourceResult>;
};

async function readSources(sources: ActivitySource[], signal: AbortSignal, budget = 20_000) {
	const results = new Map<string, ActivitySourceResult>();
	const revoked = new Set<string>();
	const dropped = new Set<string>();

	try {
		await withDeadline(budget, signal, (deadline) =>
			pMap(
				sources,
				async (source) => {
					try {
						const result = await withDeadline(8_000, deadline, source.read);

						if (!deadline.aborted) results.set(source.id, result);
					} catch (error) {
						if (source.kind === "chat" && error instanceof DroppedChatHistoryError) dropped.add(source.id);
						else if (error instanceof HTTPException && error.status === 404) revoked.add(source.id);
						else if (!deadline.aborted)
							logger.warn("activity source unavailable", { sourceId: source.id, ...serializeError(error) });
					}
				},
				{ concurrency: 6, signal: deadline },
			),
		);
	} catch (error) {
		signal.throwIfAborted();

		if (!(error instanceof DOMException && error.name === "TimeoutError")) throw error;
	}

	return { results, revoked, dropped };
}

function collectActivity(
	sources: ActivitySource[],
	results: Map<string, ActivitySourceResult>,
	revoked: Set<string>,
	allowed: Set<string>,
) {
	const entries: ActivityEntry[] = [];
	let limitedSources = 0;
	let unavailableSources = 0;

	for (const source of sources) {
		if (revoked.has(source.id) || (source.kind === "chat" && !allowed.has(source.id))) continue;
		const result = results.get(source.id);

		if (!result) {
			unavailableSources++;
			continue;
		}

		if (result.limited) limitedSources++;
		entries.push(...result.entries);
	}

	entries.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.id.localeCompare(a.id));

	return { entries, limitedSources, unavailableSources };
}

/** A board can be revoked while a slower chat is loading. Reuse the board's own access check before delivery. */
async function recheckBoards(
	userId: string,
	sources: ActivitySource[],
	results: Map<string, ActivitySourceResult>,
	revoked: Set<string>,
	signal: AbortSignal,
) {
	const checks = sources.flatMap((source): ActivitySource[] => {
		const result = results.get(source.id);

		if (source.kind !== "swarm" || !result) return [];

		return [
			{
				...source,
				read: () =>
					db.transaction(async (tx) => {
						await boardAccess(tx, source.id, { userId, agentId: null });

						return result;
					}),
			},
		];
	});

	const checked = await readSources(checks, signal, 3_000);

	for (const source of checks) {
		results.delete(source.id);
		const current = checked.results.get(source.id);

		if (current) results.set(source.id, current);

		if (checked.revoked.has(source.id)) revoked.add(source.id);
	}
}

export async function enrichParticipants(entries: ActivityEntry[]) {
	const identities = await participantDirectory(
		entries.flatMap((entry) =>
			[entry.from, entry.to].flatMap((actor) => (actor.kind === "agent" && actor.id ? [actor.id] : [])),
		),
	);

	for (const entry of entries) {
		entry.from = identities.get(entry.from.id ?? "") ?? entry.from;
		entry.to = identities.get(entry.to.id ?? "") ?? entry.to;
	}
}
