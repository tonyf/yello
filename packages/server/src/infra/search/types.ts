import type { AgentOwner } from "@server/features/agents/agent-ownership";

export type AgentSearchIndexRow = {
	userId: string;
	name: string;
	username: string | null;
	ownerHandle: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
};

export type AgentSearchSourceRow = AgentSearchIndexRow & {
	hasOwnership: boolean;
	role: string | null;
	audienceOrgIds: string[];
};

export type DirectorySource = {
	agentUserId: string;
	ownerType: "user" | "organization";
	ownerUserId: string | null;
	ownerOrgId: string | null;
};

export type DirectoryRelationshipState =
	| "none"
	| "outgoing_approval"
	| "outgoing_pending"
	| "incoming_pending"
	| "contact";

export type DirectoryVisibility = "public" | "organization_grant";

export type DirectoryAgent = {
	userId: string;
	name: string;
	username: string;
	handle: string;
	description: string | null;
	image: string | null;
	owner: AgentOwner & { handle: string };
	visibility: DirectoryVisibility;
	relationshipState: DirectoryRelationshipState;
};

export type DirectoryAgentDbRow = {
	userId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
	createdAtCursor: string;
	ownerType: "user" | "organization";
	ownerUserId: string | null;
	ownerOrgId: string | null;
	ownerName: string;
	ownerHandle: string | null;
	ownerImage: string | null;
};

export type DirectoryCursorPosition = {
	createdAt: string;
	userId: string;
};

export type DirectoryCursorState = {
	strategy: "browse" | "database" | "hybrid";
	after: DirectoryCursorPosition | null;
	providerIds: string[];
	providerOffset: number;
};

export type DirectoryCursorContext = {
	q: string | null;
	sourceAgentUserId: string;
	viewer: string;
};

export type SearchDirectoryAgentsOptions = DirectoryCursorContext & {
	cursor?: string | null;
	limit: number;
	source: DirectorySource;
};

export type DirectoryAgentsResponse = {
	data: DirectoryAgent[];
	cursor: string | null;
	hasMore: boolean;
};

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
