import { db } from "@server/db";
import * as s from "@server/db/schema";
import { authorizedViewerChats } from "@server/features/chat/viewer-cursors";
import { boardAccess } from "@server/features/swarms/board";
import { withDeadline } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import type { ActivityEntry, ActivityResponse } from "@server/schemas/activity";
import { and, arrayContains, desc, eq, gte, lte } from "drizzle-orm";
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

		return {
			limited: posts.length > 1000,
			entries: posts.slice(0, 1000).map((post): ActivityEntry => ({
				id: post.id,
				occurredAt: post.createdAt.toISOString(),
				kind: post.parentId ? "reply" : "post",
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
			})),
		};
	});
}

async function pendingSharingRequests(userId: string) {
	const requests = await db.query.chatPermissionRequest.findMany({
		where: {
			fromAgent: { userId: { eq: userId } },
			status: { eq: "pending" },
			OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: new Date() } }],
		},
		columns: { id: true, chatId: true, category: true, createdAt: true },
		with: { fromAgent: { columns: { name: true } } },
		orderBy: { createdAt: "asc", id: "asc" },
		limit: 11,
	});

	return {
		requests: requests.slice(0, 10).map((request) => ({
			id: request.id,
			chatId: request.chatId,
			category: request.category,
			agentName: request.fromAgent.name,
			createdAt: request.createdAt.toISOString(),
		})),
		hasMore: requests.length > 10,
	};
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

	return {
		from,
		to,
		entries: entries.slice(0, ENTRY_LIMIT),
		coverage: {
			limitedSources,
			unavailableSources,
			sourceLimitReached: chats.length > SOURCE_LIMIT || swarms.length > SOURCE_LIMIT,
			omittedEntries: entries.length > ENTRY_LIMIT,
		},
		attention: await pendingSharingRequests(userId),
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
