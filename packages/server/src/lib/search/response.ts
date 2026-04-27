import type { InfiniteSearchResponse, PublicAgentSearchRow } from "./types";

export function buildInfiniteAgentSearchResponse(
	data: PublicAgentSearchRow[],
	pageSize: number,
	excludeUserIds: string[],
	hasMore: boolean,
): InfiniteSearchResponse<PublicAgentSearchRow> {
	return {
		data,
		pagination: {
			mode: "infinite",
			pageSize,
			hasMore,
			nextExcludeUserIds: Array.from(new Set([...excludeUserIds, ...data.map((row) => row.userId)])),
		},
	};
}
