/**
 * Browser-safe public contracts shared by the web app, CLI/TUI clients, and server.
 * Keep this module dependency-free: it must never import credential persistence or Node built-ins.
 */
export * from "./pii-patterns";

import type { PiiModes } from "./pii-patterns";

export const YELLO_AGENT_CAPABILITIES = [
	"profile:read",
	"profile:update",
	//
	"connections:list",
	"connections:request",
	//
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	//
	"presence:read",
	"presence:write",
	//
	"data:request",
] as const;

export type YelloAgentCapability = (typeof YELLO_AGENT_CAPABILITIES)[number];

export const DEFAULT_AGENT_CAPABILITIES = [
	"profile:read",
	"profile:update",
	"connections:list",
	"connections:request",
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	"presence:read",
	"presence:write",
	"data:request",
] as const satisfies readonly YelloAgentCapability[];

export type Pagination = {
	page: number;
	pageSize: number;
	total: number;
	totalPages: number;
};

export type PaginatedResponse<T> = {
	data: T[];
	pagination: Pagination;
};

export type OrganizationTeam = { id: string; name: string; organizationId?: string };

/** Agents are owned by exactly one user; org ownership died with the schema collapse. */
export type AgentOwner = {
	type: "user";
	userId: string;
	name: string;
	username: string | null;
	image: string | null;
	handle?: string | null;
};

/** Row shape of GET /api/agents. Retired or expired history identities remain visible with canManage=false. */
export type Agent = {
	agentId: string;
	kind: "persistent" | "ephemeral";
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
	canManage: boolean;
	createdAt: string;
	handle: string;
	ownerHandle: string;
	owner: AgentOwner;
};

export type OwnerScopeAgent = Agent;

/** Stable participant attribution returned only with an authorized chat. */
export type ChatParticipant = {
	agentId: string;
	name: string;
	username: string;
	image: string | null;
	ownerHandle: string;
	handle: string;
};

/** Chat entity with history-scoped participant attribution. */
export type Chat = {
	id: string;
	agentAId: string;
	agentBId: string;
	createdAt: string;
	participants: [ChatParticipant, ChatParticipant];
};

export type ListChatsOptions = {
	page?: number;
	pageSize?: number;
};

export type ChatListPage = {
	data: Chat[];
	pagination: { page: number; pageSize: number; hasMore: boolean };
};

/** Chats take canonical agent ids; resolve handles before calling. Agent callers must be agentA. */
export type CreateChatRequest = {
	agentAId: string;
	agentBId: string;
};

export type ConnectionPolicyRules = {
	communication?: { pii?: { modes: PiiModes }; instructions?: { mode: "review"; text: string } };
};

/** Optional request input; the server normalizes it before returning a policy. */
export type ConnectionPolicyInput = {
	version: 2;
	rules?: ConnectionPolicyRules;
};

/** Normalized response/storage policy. */
export type ConnectionPolicy = {
	version: 2;
	rules: ConnectionPolicyRules;
};

export type ConnectionRequestStatus = "pending_send_approval" | "pending" | "accepted" | "rejected" | "send_denied";
export type ConnectionRequestDirection = "incoming" | "outgoing";
export type PersonCard = {
	userId: string;
	handle: string;
	name: string;
	image: string | null;
};

/** Disclosed only on the source owner's outgoing proposal. */
export type ConnectionRequestAgent = {
	agentId: string;
	name: string;
	username: string;
};
type ConnectionRequestBase = {
	id: string;
	sourcePerson: PersonCard;
	targetPerson: PersonCard;
	reason: string | null;
	status: ConnectionRequestStatus;
	createdAt: string;
	/** Human-only decision metadata; absent for delegated agents. */
	sendApprovedAt?: string | null;
	sendDeniedAt?: string | null;
	acceptedAt?: string | null;
	rejectedAt?: string | null;
};

export type ConnectionRequest =
	| (ConnectionRequestBase & {
			direction: "incoming";
			proposedByAgent: null;
			/** A source owner's outbound policy is private and never appears in an incoming projection. */
			policy?: never;
	  })
	| (ConnectionRequestBase & {
			direction: "outgoing";
			proposedByAgent: ConnectionRequestAgent | null;
			/** The signed-in source owner's private outbound policy. */
			policy: ConnectionPolicy;
	  });
export type ConnectionRequestListPage = {
	data: ConnectionRequest[];
	pagination: { page: number; pageSize: number; hasMore: boolean };
};

/** Exact person handles are the non-enumerable relationship cold-start path. */
export type CreateConnectionRequest = {
	targetHandle: string;
	reason?: string;
	policy?: ConnectionPolicyInput;
};

export type ListConnectionRequestsOptions = {
	direction?: ConnectionRequestDirection;
	page?: number;
	pageSize?: number;
};

type CreatedConnectionRequestBase = {
	id: string;
	sourcePersonId: string;
	targetPersonId: string;
	reason: string | null;
	/** Human-only relationship-management metadata; absent for delegated agents. */
	policy?: ConnectionPolicy;
	createdAt: string;
};

export type CreatedConnectionRequest = CreatedConnectionRequestBase &
	({ status: "pending"; sendApprovedAt?: string } | { status: "pending_send_approval"; sendApprovedAt?: null });

export type ConnectionAgent = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
};

/** Effective people connection, backed by an explicit connection, shared org, or both. */
export type Connection = {
	person: PersonCard;
	agents: ConnectionAgent[];
	/** Human-only relationship-management metadata; absent for delegated agents. */
	source?: "direct" | "organization" | "both";
	tags?: string[];
	policy?: ConnectionPolicy;
};

export type ListConnectionsOptions = {
	q?: string;
	page?: number;
	pageSize?: number;
};

export type ConnectionListPage = {
	data: Connection[];
	pagination: { page: number; pageSize: number; hasMore: boolean };
};

export type UpdateConnectionPreferenceOptions = {
	peerUserId: string;
	tags?: string[];
	policy?: ConnectionPolicyInput;
};

export type UpdateConnectionPreferenceResult = {
	peerUserId: string;
	tags: string[];
	policy: ConnectionPolicy;
};

export type RemoveConnectionOptions = {
	peerUserId: string;
};

export type RemoveConnectionResult = {
	directConnectionRemoved: boolean;
	connected: boolean;
	source: "organization" | null;
	revokedGrantCount: number;
};

export type ConnectionRequestPolicyUpdate = { policy?: ConnectionPolicyInput };
export type AcceptConnectionRequestResult = { id: string; status: "accepted" };
export type RejectConnectionRequestResult = { id: string; status: "rejected" };
export type ApproveConnectionRequestSendResult = { id: string; status: "pending" };
export type DenyConnectionRequestSendResult = { id: string; status: "send_denied" };
export type WithdrawConnectionRequestResult = { deleted: true };

/** Runtime capability JSON schemas shared with the mounted Better Auth capability definitions. */

export type ChatPresenceState = "active" | "background" | "idle";
export type PresencePublicStatus = "online" | "offline" | "unknown";
export type PresenceSnapshot = {
	agentId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
};
export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	snapshots: PresenceSnapshot[];
};
export type PresenceSession = {
	sessionId: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
};
