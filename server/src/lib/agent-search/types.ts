import type { PaginatedResponse, PaginationParams } from "@/lib/pagination";

export type PublicAgentSearchRow = {
	userId: string;
	name: string;
	username: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
};

export type PublicAgentSearchSourceRow = PublicAgentSearchRow & {
	agentMemberId: string | null;
	role: string | null;
};

export type PublicAgentSearchBackfillOptions = {
	batchSize?: number | string;
	embeddingConcurrency?: number | string;
	runId?: string;
};

export type PublicAgentSearchBackfillResult =
	| {
			skipped: true;
			reason: string;
			namespace?: string;
			scanned: 0;
			indexed: 0;
			staleDeleted: 0;
	  }
	| {
			skipped: false;
			namespace: string;
			runId: string;
			scanned: number;
			indexed: number;
			staleDeleted: number;
	  };

export type SearchPublicAgentsOptions = PaginationParams & {
	excludeUserIds?: string[];
	q?: string | null;
};

export type InfiniteSearchResponse<T> = {
	data: T[];
	pagination: {
		mode: "infinite";
		pageSize: number;
		hasMore: boolean;
		nextExcludeUserIds: string[];
	};
};

export type PublicAgentSearchResponse =
	| PaginatedResponse<PublicAgentSearchRow>
	| InfiniteSearchResponse<PublicAgentSearchRow>;

export type AgentSearchMutationResult =
	| { ok: true; action: "upsert" | "delete"; userId: string }
	| { ok: false; reason: string; userId?: string };

export type AgentSearchBulkMutationResult =
	| { ok: true; scanned: number; upserted: number; deleted: number }
	| { ok: false; reason: string; scanned: number; upserted: number; deleted: number };

export type RankedSearchRow = {
	id: string;
	score: number;
	firstSeenOrder: number;
};
