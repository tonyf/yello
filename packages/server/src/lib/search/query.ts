import type { Namespace } from "@turbopuffer/turbopuffer/resources";
import { createEmbedding, getMissingTurbopufferConfig, getTurbopufferNamespace } from "@/lib/turbopuffer";
import { getAgentSearchNamespaceName } from "./constants";
import { getHybridCandidateLimit, reciprocalRankFusion } from "./ranking";
import { buildInfiniteAgentSearchResponse } from "./response";
import { hydratePublicAgentRows, searchPublicAgentsFromDb, searchPublicAgentsFromDbInfinite } from "./source";
import { getPublicAgentIndexFilter } from "./turbopuffer";
import type { PublicAgentSearchResponse, PublicAgentSearchRow, SearchPublicAgentsOptions } from "./types";

export async function searchPublicAgents({
	excludeUserIds = [],
	q,
	page,
	pageSize,
	visiblePrivateAgentUserIds = [],
}: SearchPublicAgentsOptions): Promise<PublicAgentSearchResponse> {
	const search = q?.trim();

	if (!search) {
		return searchPublicAgentsFromDb({ page, pageSize, visiblePrivateAgentUserIds });
	}

	if (visiblePrivateAgentUserIds.length > 0) {
		return searchPublicAgentsFromDbInfinite({
			excludeUserIds,
			q: search,
			page,
			pageSize,
			visiblePrivateAgentUserIds,
		});
	}

	const namespaceName = getAgentSearchNamespaceName();
	const missing = [
		...getMissingTurbopufferConfig(namespaceName, "TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE"),
		...(!process.env.OPENAI_API_KEY ? ["OPENAI_API_KEY"] : []),
	];

	if (missing.length > 0) {
		return searchPublicAgentsFromDbInfinite({
			excludeUserIds,
			q: search,
			page,
			pageSize,
			visiblePrivateAgentUserIds,
		});
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return searchPublicAgentsFromDbInfinite({
			excludeUserIds,
			q: search,
			page,
			pageSize,
			visiblePrivateAgentUserIds,
		});
	}

	try {
		const ranking = await hybridSearchPublicAgentRows(namespace, search, pageSize, excludeUserIds);
		if (ranking.length === 0) {
			return buildInfiniteAgentSearchResponse([], pageSize, excludeUserIds, false);
		}

		const hydratedRows = await hydratePublicAgentRows(
			ranking.map((row) => row.id),
			visiblePrivateAgentUserIds,
		);
		const hydratedRowsById = new Map(hydratedRows.map((row) => [row.userId, row]));
		const orderedRows = ranking
			.map((row) => hydratedRowsById.get(row.id))
			.filter((row): row is PublicAgentSearchRow => !!row);
		const data = orderedRows.slice(0, pageSize);

		return buildInfiniteAgentSearchResponse(data, pageSize, excludeUserIds, orderedRows.length > pageSize);
	} catch (error) {
		console.warn("[agent-search] Hybrid search failed, falling back to DB", {
			error: error instanceof Error ? error.message : String(error),
			namespace: namespaceName,
		});
		return searchPublicAgentsFromDbInfinite({
			excludeUserIds,
			q: search,
			page,
			pageSize,
			visiblePrivateAgentUserIds,
		});
	}
}

async function hybridSearchPublicAgentRows(
	namespace: Namespace,
	search: string,
	pageSize: number,
	excludeUserIds: string[],
) {
	const candidateLimit = getHybridCandidateLimit(pageSize + 1);
	const filter = getPublicAgentIndexFilter(excludeUserIds);
	const queryVector = await createEmbedding(search);

	const response = await namespace.multiQuery({
		queries: [
			{
				distance_metric: "cosine_distance",
				filters: filter,
				rank_by: ["vector", "ANN", queryVector],
				limit: candidateLimit,
			},
			{
				filters: filter,
				rank_by: ["searchText", "BM25", search, { last_as_prefix: true }],
				limit: candidateLimit,
			},
		],
	});

	return reciprocalRankFusion([response.results[0]?.rows ?? [], response.results[1]?.rows ?? []]);
}
