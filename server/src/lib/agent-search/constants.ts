import type { AttributeSchema } from "@turbopuffer/turbopuffer/resources";

export const AGENT_SEARCH_INDEX_NAME = "public-agent";

export const DEFAULT_WRITE_BATCH_SIZE = 100;
export const DEFAULT_EMBEDDING_CONCURRENCY = 4;
export const HYBRID_SEARCH_CANDIDATE_MULTIPLIER = 5;
export const HYBRID_SEARCH_MIN_CANDIDATES = 40;
export const HYBRID_SEARCH_MAX_CANDIDATES = 200;
export const RECIPROCAL_RANK_FUSION_K = 60;
export const STALE_DELETE_ATTEMPT_LIMIT = 100;

export const AGENT_SEARCH_SCHEMA = {
	indexName: { type: "string", filterable: true },
	backfillRunId: { type: "string", filterable: true },
	userId: { type: "string", filterable: true },
	name: { type: "string" },
	username: { type: "string", filterable: true },
	description: { type: "string" },
	image: { type: "string" },
	isPublic: { type: "bool", filterable: true },
	indexedAt: { type: "datetime", filterable: true },
	searchText: { type: "string", full_text_search: true },
} satisfies Record<string, AttributeSchema>;

export function getAgentSearchNamespaceName() {
	return process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE ?? process.env.TURBOPUFFER_NAMESPACE;
}
