import { createEmbedding, getMissingTurbopufferConfig, getTurbopufferNamespace } from "@server/infra/turbopuffer";
import type { Namespace } from "@turbopuffer/turbopuffer/resources";
import { getAgentSearchNamespaceName } from "./constants";
import { DirectoryCursorError, decodeDirectoryCursor, encodeDirectoryCursor } from "./cursor";
import { getHybridCandidateLimit, reciprocalRankFusion } from "./ranking";
import { hydrateDirectoryRows, loadDirectoryRows, toDirectoryAgents } from "./source";
import { getAgentDirectoryIndexFilter } from "./turbopuffer";
import type {
	DirectoryAgentDbRow,
	DirectoryAgentsResponse,
	DirectoryCursorContext,
	DirectoryCursorPosition,
	DirectoryCursorState,
	SearchDirectoryAgentsOptions,
} from "./types";

const MAX_HYBRID_SNAPSHOT_CANDIDATES = 100;

function positionFor(row: DirectoryAgentDbRow): DirectoryCursorPosition {
	return { createdAt: row.createdAtCursor, userId: row.userId };
}

function cursorContext(options: SearchDirectoryAgentsOptions): DirectoryCursorContext {
	return {
		q: options.q,
		sourceAgentUserId: options.sourceAgentUserId,
		viewer: options.viewer,
	};
}

function nextCursor(state: DirectoryCursorState, context: DirectoryCursorContext, hasMore: boolean) {
	return hasMore ? encodeDirectoryCursor(state, context) : null;
}

function fitProviderSnapshot(providerIds: string[], context: DirectoryCursorContext) {
	let low = 0;
	let high = providerIds.length;
	let best: string[] = [];
	while (low <= high) {
		const midpoint = Math.floor((low + high) / 2);
		const candidate = providerIds.slice(0, midpoint);
		try {
			encodeDirectoryCursor(
				{
					strategy: "hybrid",
					after: { createdAt: "9999-12-31T23:59:59.999999", userId: "x".repeat(512) },
					providerIds: candidate,
					providerOffset: 0,
				},
				context,
			);
			best = candidate;
			low = midpoint + 1;
		} catch (error) {
			if (!(error instanceof DirectoryCursorError)) throw error;
			high = midpoint - 1;
		}
	}
	return best;
}

async function databasePage(
	options: SearchDirectoryAgentsOptions,
	state: DirectoryCursorState,
	excludedAgentUserIds: string[] = [],
): Promise<DirectoryAgentsResponse> {
	const rows = await loadDirectoryRows({
		after: state.after,
		excludedAgentUserIds,
		limit: options.limit + 1,
		q: options.q,
		source: options.source,
	});
	const pageRows = rows.slice(0, options.limit);
	const hasMore = rows.length > options.limit;
	return {
		data: await toDirectoryAgents(pageRows, options.source.agentUserId),
		cursor: nextCursor(
			{
				...state,
				strategy: state.strategy === "browse" ? "browse" : "database",
				after:
					pageRows.length > 0 ? positionFor(pageRows[pageRows.length - 1] as DirectoryAgentDbRow) : state.after,
			},
			cursorContext(options),
			hasMore,
		),
		hasMore,
	};
}

export async function searchDirectoryAgents(options: SearchDirectoryAgentsOptions): Promise<DirectoryAgentsResponse> {
	const context = cursorContext(options);
	const decoded = decodeDirectoryCursor(options.cursor, context);
	const initialState: DirectoryCursorState = {
		strategy: options.q ? "hybrid" : "browse",
		after: null,
		providerIds: [],
		providerOffset: 0,
	};
	const state = decoded ?? initialState;

	if ((!options.q && state.strategy !== "browse") || (options.q && state.strategy === "browse")) {
		throw new DirectoryCursorError();
	}
	if (!options.q || state.strategy === "database") {
		return databasePage(options, state, state.providerIds);
	}

	let providerIds = state.providerIds;
	if (!decoded) {
		const namespaceName = getAgentSearchNamespaceName();
		const missing = [
			...getMissingTurbopufferConfig(namespaceName, "TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE"),
			...(!process.env.OPENAI_API_KEY ? ["OPENAI_API_KEY"] : []),
		];
		const namespace = missing.length === 0 ? getTurbopufferNamespace(namespaceName) : null;
		if (!namespace) return databasePage(options, { ...initialState, strategy: "database" });

		try {
			providerIds = await hybridSearchDirectoryIds(
				namespace,
				options.q as string,
				options.limit,
				options.source.agentUserId,
				options.source.ownerOrgId ? [options.source.ownerOrgId] : [],
			);
		} catch (error) {
			console.warn("[agent-directory] Hybrid search failed, falling back to DB", {
				error: error instanceof Error ? error.message : String(error),
				namespace: namespaceName,
			});
			return databasePage(options, { ...initialState, strategy: "database" });
		}
		if (providerIds.length === 0) {
			return databasePage(options, { ...initialState, strategy: "database" });
		}
	}

	const hydrated = await hydrateDirectoryRows(providerIds, options.source);
	const hydratedById = new Map(hydrated.map((row) => [row.userId, row]));
	const providerOffsetBeforeAuthorization = state.providerOffset;
	const authorizedProviderOffset = providerIds
		.slice(0, providerOffsetBeforeAuthorization)
		.filter((userId) => hydratedById.has(userId)).length;
	providerIds = providerIds.filter((userId) => hydratedById.has(userId));
	if (!decoded) providerIds = fitProviderSnapshot(providerIds, context);

	const providerRows: DirectoryAgentDbRow[] = [];
	let providerOffset = authorizedProviderOffset;
	for (; providerOffset < providerIds.length && providerRows.length < options.limit; providerOffset += 1) {
		const row = hydratedById.get(providerIds[providerOffset] as string);
		if (row) providerRows.push(row);
	}
	const remainingProviderRows = providerIds.slice(providerOffset).some((userId) => hydratedById.has(userId));

	if (providerRows.length >= options.limit && remainingProviderRows) {
		return {
			data: await toDirectoryAgents(providerRows, options.source.agentUserId),
			cursor: encodeDirectoryCursor(
				{
					strategy: "hybrid",
					after: state.after,
					providerIds,
					providerOffset,
				},
				context,
			),
			hasMore: true,
		};
	}

	const remaining = options.limit - providerRows.length;
	const databaseRows = await loadDirectoryRows({
		after: state.after,
		excludedAgentUserIds: providerIds,
		limit: remaining + 1,
		q: options.q,
		source: options.source,
	});
	const databasePageRows = databaseRows.slice(0, remaining);
	const pageRows = [...providerRows, ...databasePageRows];
	const hasMore = databaseRows.length > remaining;
	return {
		data: await toDirectoryAgents(pageRows, options.source.agentUserId),
		cursor: nextCursor(
			{
				strategy: "hybrid",
				after:
					databasePageRows.length > 0
						? positionFor(databasePageRows[databasePageRows.length - 1] as DirectoryAgentDbRow)
						: state.after,
				providerIds,
				providerOffset: providerIds.length,
			},
			context,
			hasMore,
		),
		hasMore,
	};
}

async function hybridSearchDirectoryIds(
	namespace: Namespace,
	search: string,
	pageSize: number,
	sourceAgentUserId: string,
	audienceOrgIds: string[],
) {
	const candidateLimit = Math.min(getHybridCandidateLimit(pageSize + 1), MAX_HYBRID_SNAPSHOT_CANDIDATES);
	const filter = getAgentDirectoryIndexFilter([sourceAgentUserId], audienceOrgIds);
	const queryVector = await createEmbedding(search);
	const response = await namespace.multiQuery({
		queries: [
			{
				distance_metric: "cosine_distance",
				filters: filter,
				include_attributes: [],
				rank_by: ["vector", "ANN", queryVector],
				limit: candidateLimit,
			},
			{
				filters: filter,
				include_attributes: [],
				rank_by: ["searchText", "BM25", search, { last_as_prefix: true }],
				limit: candidateLimit,
			},
		],
	});

	return reciprocalRankFusion([response.results[0]?.rows ?? [], response.results[1]?.rows ?? []])
		.slice(0, candidateLimit)
		.map((row) => row.id);
}
