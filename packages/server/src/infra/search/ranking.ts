import type { Row } from "@turbopuffer/turbopuffer/resources";
import {
	HYBRID_SEARCH_CANDIDATE_MULTIPLIER,
	HYBRID_SEARCH_MAX_CANDIDATES,
	HYBRID_SEARCH_MIN_CANDIDATES,
	RECIPROCAL_RANK_FUSION_K,
} from "./constants";
import type { RankedSearchRow } from "./types";

export function reciprocalRankFusion(resultLists: Row[][], k = RECIPROCAL_RANK_FUSION_K): RankedSearchRow[] {
	const scores = new Map<string, RankedSearchRow>();

	for (const [listIndex, results] of Array.from(resultLists.entries())) {
		for (const [resultIndex, result] of Array.from(results.entries())) {
			const id = String(result.id);
			const current = scores.get(id);
			const score = (current?.score ?? 0) + 1 / (k + resultIndex + 1);
			scores.set(id, {
				id,
				score,
				firstSeenOrder: current?.firstSeenOrder ?? listIndex * HYBRID_SEARCH_MAX_CANDIDATES + resultIndex,
			});
		}
	}

	return Array.from(scores.values()).sort(
		(left, right) =>
			right.score - left.score || left.firstSeenOrder - right.firstSeenOrder || left.id.localeCompare(right.id),
	);
}

export function getHybridCandidateLimit(requestedRows: number) {
	return Math.min(
		Math.max(requestedRows * HYBRID_SEARCH_CANDIDATE_MULTIPLIER, HYBRID_SEARCH_MIN_CANDIDATES),
		HYBRID_SEARCH_MAX_CANDIDATES,
	);
}
