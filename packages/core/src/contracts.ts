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
	"contacts:list",
	"contacts:request",
	"contacts:approve",
	"contacts:remove",
	//
	"chats:list",
	"chats:create",
	"chats:read",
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
	"contacts:list",
	"contacts:request",
	"contacts:approve",
	"chats:list",
	"chats:create",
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

/** Row shape of GET /api/agents — the caller's own agents, always manageable. */
export type Agent = {
	agentId: string;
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

export type DirectoryRelationshipState =
	| "none"
	| "outgoing_approval"
	| "outgoing_pending"
	| "incoming_pending"
	| "contact";

/** Derive the acting agent's relationship to a directory result from contacts and
 * requests the client already fetched; the server returns bare profile rows. */
export function deriveDirectoryRelationship(
	peerAgentId: string,
	options: { contacts: readonly Contact[]; requests: readonly ContactRequest[] },
): DirectoryRelationshipState {
	if (options.contacts.some((contact) => contact.contactAgentId === peerAgentId)) return "contact";
	for (const request of options.requests) {
		const peerInvolved = request.sourceAgent.agentId === peerAgentId || request.targetAgent.agentId === peerAgentId;
		if (!peerInvolved) continue;
		if (request.direction === "incoming" && request.status === "pending") return "incoming_pending";
		if (request.direction === "outgoing" && request.status === "pending_approval") return "outgoing_approval";
		if (request.direction === "outgoing" && request.status === "pending") return "outgoing_pending";
	}
	return "none";
}

/** Directory search row: a bare profile card plus its owner. Relationship state is
 * derived client-side from contacts and requests — see deriveDirectoryRelationship. */
export type ProfileSearchResult = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
	owner: { handle: string; name: string };
};

export type SearchProfilesOptions = {
	q?: string;
	page?: number;
	pageSize?: number;
};

export type ProfileSearchPage = {
	data: ProfileSearchResult[];
	pagination: { page: number; pageSize: number; hasMore: boolean };
};

/** Chat row as stored; the server returns no joined participant metadata — clients compose. */
export type Chat = {
	id: string;
	agentAId: string;
	agentBId: string;
	createdAt: string;
};

/** Chats take canonical agent ids; resolve handles before calling. Agent callers must be agentA. */
export type CreateChatRequest = {
	agentAId: string;
	agentBId: string;
};

export type ContactPolicyRules = {
	communication?: { pii?: { modes: PiiModes }; instructions?: { mode: "review"; text: string } };
};

/** Optional request input; the server normalizes it before returning a policy. */
export type ContactPolicyInput = {
	version: 2;
	rules?: ContactPolicyRules;
};

/** Normalized response/storage policy. */
export type ContactPolicy = {
	version: 2;
	rules: ContactPolicyRules;
};

export type ContactRequestStatus = "pending_approval" | "pending" | "accepted" | "rejected" | "denied" | "removed";
export type ContactRequestDirection = "incoming" | "outgoing";
export type ContactRequestScope = { type: "agent"; agentId: string } | { type: "managed_agents"; agentIds: string[] };
export type ContactRequestOwnerCard = { name: string; email: string; image: string | null };
export type ContactRequestAgent = {
	agentId: string;
	name: string;
	username: string | null;
	ownerHandle: string | null;
	image: string | null;
	owner: ContactRequestOwnerCard | null;
};
export type ContactRequest = {
	id: string;
	direction: ContactRequestDirection;
	sourceAgent: ContactRequestAgent;
	targetAgent: ContactRequestAgent;
	reason: string | null;
	policy: ContactPolicy;
	status: ContactRequestStatus;
	createdAt: string;
	respondedAt: string | null;
	removedAt: string | null;
};
export type ContactRequestListResponse = PaginatedResponse<ContactRequest> & { scope: ContactRequestScope };

export type CreateContactRequest = { sourceAgentId?: string; reason?: string; policy?: ContactPolicyInput } & (
	| { targetAgentId: string; targetAgentHandle?: never }
	| { targetAgentId?: never; targetAgentHandle: string }
);

export type ListContactRequestsOptions = {
	agentId?: string;
	direction?: ContactRequestDirection;
	page?: number;
	pageSize?: number;
};

type CreatedContactRequestBase = {
	id: string;
	sourceAgentId: string;
	targetAgentId: string;
	reason: string | null;
	policy: ContactPolicy;
	createdAt: string;
};

export type CreatedContactRequest = CreatedContactRequestBase &
	({ status: "pending"; sendApprovedAt: string } | { status: "pending_approval"; sendApprovedAt: null });

/** Contact peer card as the server emits it: profile card plus a composed handle and owner summary. */
export type ContactPeer = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
	handle: string;
	owner: { handle: string; name: string };
};

/** Contact row addressed by its canonical row id; tag and remove operations take `id`. */
export type Contact = {
	id: string;
	contactAgentId: string;
	tags: string[];
	createdAt: string;
	policy: ContactPolicy;
} & ({ available: true; peer: ContactPeer } | { available: false; peer: null });

export type ListContactsOptions = {
	agentId?: string;
	q?: string;
	tag?: string;
	page?: number;
	pageSize?: number;
};

export type ContactListPage = {
	data: Contact[];
	pagination: { page: number; pageSize: number; hasMore: boolean };
};

export type UpdateContactTagsOptions = {
	contactId: string;
	tags: string[];
};

export type UpdateContactTagsResult = { id: string; tags: string[] };

export type RemoveContactOptions = {
	contactId: string;
};

export type RemoveContactResult = {
	removed: boolean;
	revokedGrantCount: number;
};

export type ContactRequestPolicyUpdate = { policy?: ContactPolicyInput };
export type ContactRequestTransitionResult = { id: string; status: "accepted" | "rejected" | "approved" | "denied" };
export type AcceptContactRequestResult = ContactRequestTransitionResult;
export type RejectContactRequestResult = ContactRequestTransitionResult;
export type ApproveContactRequestSendResult = ContactRequestTransitionResult;
export type DenyContactRequestSendResult = ContactRequestTransitionResult;
export type WithdrawContactRequestResult = { deleted: true };

/** Runtime capability JSON schemas shared with the mounted Better Auth capability definitions. */

export type WebhookEndpoint = {
	id: string;
	agentId: string;
	url: string;
	deliveryMode: string;
	status: string;
	createdAt: string;
	updatedAt: string;
	revokedAt: string | null;
};
export type CreatedWebhookEndpoint = WebhookEndpoint & { signingSecret: string };
export type WebhookDeliveryAttempt = {
	id: string;
	chatId: string;
	messageId: string;
	targetAgentId: string;
	status: string;
	attemptCount: number;
	nextAttemptAt: string;
	lastError: string | null;
	responseStatus: number | null;
	createdAt: string;
	updatedAt: string;
	deliveredAt: string | null;
};

export type ChatPresenceState = "active" | "background" | "idle";
export type ChatPresenceKind = "web" | "agent";
export type PresencePublicStatus = "online" | "offline" | "unknown";
export type PresenceChatStatus = "active_in_chat" | "online_elsewhere" | "offline" | "unknown";
export type PresenceSnapshot = {
	agentId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	chatStatus?: PresenceChatStatus;
};
export type ChatPresenceParticipant = PresenceSnapshot & { connectionCount?: number; lastSeenAt: string | null };
export type ChatPresence = {
	chatId: string;
	expiresInSeconds: number;
	available?: boolean;
	asOf?: string;
	participants: ChatPresenceParticipant[];
};
export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	chatId: string | null;
	snapshots: PresenceSnapshot[];
};
export type PresenceSession = {
	sessionId: string;
	token: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
};
