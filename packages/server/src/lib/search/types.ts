import type { PaginatedResponse, PaginationParams } from "@/lib/pagination";

export type PublicAgentSearchRow = {
	userId: string;
	name: string;
	username: string | null;
	organizationSlug: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
};

export type PublicAgentSearchSourceRow = PublicAgentSearchRow & {
	agentMemberId: string | null;
	role: string | null;
};

export type SearchPublicAgentsOptions = PaginationParams & {
	excludeUserIds?: string[];
	q?: string | null;
	visiblePrivateAgentUserIds?: string[];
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
	// Search indexing is unconfigured (no Turbopuffer/OpenAI): mutations proceed and search
	// degrades to the database fallback. Distinct from ok:false (configured but failing).
	| { ok: true; action: "skipped"; reason: string; userId: string }
	| { ok: false; reason: string; userId?: string };

export type RankedSearchRow = {
	id: string;
	score: number;
	firstSeenOrder: number;
};
