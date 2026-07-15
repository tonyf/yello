import type { AttributeSchema } from "@turbopuffer/turbopuffer/resources";

export const AGENT_SEARCH_INDEX_NAME = "agent-directory";
export const AGENT_SEARCH_READ_INDEX_NAMES = [AGENT_SEARCH_INDEX_NAME, "public-agent"] as const;
export const AGENT_SEARCH_VECTOR_DIMENSIONS = 1536;
export const AGENT_SEARCH_VECTOR_SCHEMA_TYPE = `[${AGENT_SEARCH_VECTOR_DIMENSIONS}]f16`;

export const HYBRID_SEARCH_CANDIDATE_MULTIPLIER = 5;
export const HYBRID_SEARCH_MIN_CANDIDATES = 40;
export const HYBRID_SEARCH_MAX_CANDIDATES = 200;
export const RECIPROCAL_RANK_FUSION_K = 60;

export const AGENT_SEARCH_SCHEMA = {
	audienceOrgIds: { type: "[]string", filterable: true },
	isPublic: { type: "bool", filterable: true },
	indexName: { type: "string", filterable: true },
	searchText: { type: "string", full_text_search: true, filterable: false },
	vector: { type: AGENT_SEARCH_VECTOR_SCHEMA_TYPE, ann: true },
} satisfies Record<string, AttributeSchema>;

export function getAgentSearchNamespaceName() {
	return process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE ?? process.env.TURBOPUFFER_NAMESPACE;
}
