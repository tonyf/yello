import { db } from "@server/db";
import * as s from "@server/db/schema";
import { authorizedViewerChats } from "@server/features/chat/viewer-cursors";
import { boardAccess } from "@server/features/swarms/board";
import { withDeadline } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import type { ActivityEntry, ActivityResponse } from "@server/schemas/activity";
import { and, arrayContains, desc, eq, gte, lte, inArray } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import pMap from "p-map";
import { readChatActivity, type ActivitySourceResult } from "./chat-history";

const SOURCE_LIMIT = 100;

const ENTRY_LIMIT = 2000;

const WINDOWS = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 };

async function readBoardActivity(
	swarmId: string,
	userId: string,
	from: string,
	to: string,
): Promise<ActivitySourceResult> {
	return db.transaction(async (tx) => {
		const access = await boardAccess(tx, swarmId, { userId, agentId: null });

		const posts = await tx
			.select()
			.from(s.swarmPost)
			.where(
				and(
					eq(s.swarmPost.swarmId, swarmId),
					arrayContains(s.swarmPost.audience, [userId]),
					gte(s.swarmPost.createdAt, new Date(from)),
					lte(s.swarmPost.createdAt, new Date(to)),
				),
			)
			.orderBy(desc(s.swarmPost.createdAt), desc(s.swarmPost.id))
			.limit(1001);

		const rootIds = [...new Set(posts.slice(0, 1000).flatMap((post) => (post.parentId ? [post.parentId] : [])))];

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
			limited: posts.length > 1000,
			entries: posts.slice(0, 1000).map(project),
			threadRoots: roots.map(project),
		};
	});
}

/** Only the sender's owner can review a request; retain resolved outcomes in the feed. */
async function sharingRequests(userId: string, from: string) {
	const requests = await db.query.chatPermissionRequest.findMany({
		where: {
			fromAgent: { userId: { eq: userId } },
			OR: [
				{ createdAt: { gte: new Date(from) } },
				{ approvedAt: { gte: new Date(from) } },
				{ deniedAt: { gte: new Date(from) } },
				{ status: { eq: "pending" }, OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: new Date() } }] },
			],
		},
		columns: {
			id: true,
			chatId: true,
			fromAgentId: true,
			toAgentId: true,
			category: true,
			preview: true,
			context: true,
			status: true,
			createdAt: true,
			approvedAt: true,
			deniedAt: true,
			expiresAt: true,
		},
		with: { fromAgent: { columns: { name: true } } },
		orderBy: { createdAt: "desc", id: "desc" },
		limit: 101,
	});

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
		requests: visible.slice(0, 100).flatMap((r) => {
			const sender = identities.get(r.fromAgentId),
				recipient = identities.get(r.toAgentId);

			if (!sender || !recipient) return [];

			return [
				{
					id: r.id,
					chatId: r.chatId,
					agentName: r.fromAgent.name,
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
							: r.expiresAt && r.expiresAt <= new Date()
								? ("expired" as const)
								: ("pending" as const),
					grantId: r.status === "approved" ? (grantIds.get(r.id) ?? null) : null,
					decidedAt: (r.approvedAt ?? r.deniedAt)?.toISOString() ?? null,
				},
			];
		}),
		hasMore: requests.length > 100,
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

/** A read projection over authorized conversations, with explicit coverage instead of invented totals. */
export async function viewerActivity(
	userId: string,
	window: keyof typeof WINDOWS,
	signal: AbortSignal,
): Promise<ActivityResponse> {
	const to = new Date().toISOString();
	const from = new Date(Date.parse(to) - WINDOWS[window]).toISOString();

	const [chats, swarms] = await Promise.all([
		db.query.chat.findMany({
			where: { OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }] },
			columns: { id: true, storage: true },
			with: {
				agentA: { columns: { id: true, name: true, image: true } },
				agentB: { columns: { id: true, name: true, image: true } },
			},
			orderBy: { createdAt: "desc", id: "desc" },
			limit: SOURCE_LIMIT + 1,
		}),
		db.query.swarm.findMany({
			where: {
				OR: [
					{ ownerUserId: { eq: userId } },
					{ members: { status: { eq: "active" }, agent: { userId: { eq: userId } } } },
				],
			},
			columns: { id: true },
			orderBy: { createdAt: "desc", id: "desc" },
			limit: SOURCE_LIMIT + 1,
		}),
	]);

	const sources = [
		...chats.slice(0, SOURCE_LIMIT).map((chat) => ({
			id: chat.id,
			kind: "chat" as const,
			read: (signal: AbortSignal) => readChatActivity(chat, from, to, signal),
		})),
		...swarms.slice(0, SOURCE_LIMIT).map((swarm) => ({
			id: swarm.id,
			kind: "swarm" as const,
			read: () => readBoardActivity(swarm.id, userId, from, to),
		})),
	];

	const { results, revoked } = await readSources(sources, signal);

	// Chat ownership may change while stream I/O is running. Match the existing viewer cursor boundary.
	const authorized = await authorizedViewerChats(
		userId,
		chats.slice(0, SOURCE_LIMIT).map((chat) => chat.id),
	);

	await recheckBoards(userId, sources, results, revoked, signal);
	const allowed = new Set(authorized.map((chat) => chat.id));
	const { entries, limitedSources, unavailableSources } = collectActivity(sources, results, revoked, allowed);

	const visibleEntries = entries.slice(0, ENTRY_LIMIT);
	const parentIds = new Set(visibleEntries.flatMap((entry) => (entry.parentId ? [entry.parentId] : [])));

	const threadRoots = [...results.values()].flatMap((result) =>
		(result.threadRoots ?? []).filter((root) => parentIds.has(root.id)),
	);

	const identities = await participantDirectory(
		[...visibleEntries, ...threadRoots].flatMap((entry) =>
			[entry.from, entry.to].flatMap((actor) => (actor.kind === "agent" && actor.id ? [actor.id] : [])),
		),
	);

	for (const entry of [...visibleEntries, ...threadRoots]) {
		entry.from = identities.get(entry.from.id ?? "") ?? entry.from;
		entry.to = identities.get(entry.to.id ?? "") ?? entry.to;
	}

	return {
		from,
		to,
		entries: visibleEntries,
		threadRoots,
		coverage: {
			limitedSources,
			unavailableSources,
			sourceLimitReached: chats.length > SOURCE_LIMIT || swarms.length > SOURCE_LIMIT,
			omittedEntries: entries.length > ENTRY_LIMIT,
		},
		attention: await sharingRequests(userId, from),
	};
}

type ActivitySource = {
	id: string;
	kind: "chat" | "swarm";
	read: (signal: AbortSignal) => Promise<ActivitySourceResult>;
};

async function readSources(sources: ActivitySource[], signal: AbortSignal, budget = 20_000) {
	const results = new Map<string, ActivitySourceResult>();
	const revoked = new Set<string>();

	try {
		await withDeadline(budget, signal, (deadline) =>
			pMap(
				sources,
				async (source) => {
					try {
						const result = await withDeadline(8_000, deadline, source.read);

						if (!deadline.aborted) results.set(source.id, result);
					} catch (error) {
						if (error instanceof HTTPException && error.status === 404) revoked.add(source.id);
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

	return { results, revoked };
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
