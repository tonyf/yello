/**
 * Browser-safe public contracts shared by the web app, CLI/TUI clients, and server.
 * Keep this module dependency-free: it must never import credential persistence or Node built-ins.
 */
export * from "./pii-patterns";

import type { PiiModes } from "./pii-patterns";

export const YELLO_AGENT_CAPABILITIES = [
	"profile:read",
	"profile:update",
	"contacts:list",
	"contacts:request",
	"contacts:approve",
	"contacts:remove",
	"chats:list",
	"chats:create",
	"chats:read",
	"chats:send",
	"presence:read",
	"presence:write",
	"data:request",
] as const;

export type YelloAgentCapability = (typeof YELLO_AGENT_CAPABILITIES)[number];

export const DEFAULT_AGENT_CAPABILITIES = [
	"profile:read",
	"contacts:list",
	"contacts:request",
	"contacts:approve",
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

export type AgentOwner =
	| {
			type: "user";
			userId: string;
			name: string;
			username: string | null;
			image: string | null;
			handle?: string | null;
	  }
	| {
			type: "organization";
			organizationId: string;
			name: string;
			slug: string;
			logo: string | null;
			handle?: string | null;
	  };

export type Agent = {
	userId: string;
	name: string;
	createdAt: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	image?: string | null;
	isPublic: boolean | null;
	canManage?: boolean;
	teamId?: string | null;
	owner: AgentOwner | null;
	ownerHandle: string | null;
	handle: string | null;
	callerRelation?: "managed" | "self" | "same_owner";
};

export type Chat = {
	id: string;
	userAId: string;
	userBId: string;
	createdAt: string;
	userAName: string;
	userAImage: string | null;
	userAUsername: string | null;
	userAOwnerHandle?: string | null;
	userBName: string;
	userBImage: string | null;
	userBUsername: string | null;
	userBOwnerHandle?: string | null;
	readCursors?: Record<string, number>;
};

export type CreateChatRequest = { agentUserId?: string } & (
	| { peerAgentUserId: string; peerAgentHandle?: string }
	| { peerAgentUserId?: string; peerAgentHandle: string }
);

export type ContactPolicy = {
	version: 2;
	rules: { communication?: { pii?: { modes: PiiModes }; instructions?: { mode: "review"; text: string } } };
};

export type ContactRequestStatus = "pending_approval" | "pending" | "accepted" | "rejected" | "denied" | "removed";
export type ContactRequestDirection = "incoming" | "outgoing";
export type ContactRequestScope =
	| { type: "agent"; agentUserId: string }
	| { type: "managed_agents"; agentUserIds: string[] };
export type ContactRequestOwnerCard = { name: string; email: string; image: string | null };
export type ContactRequestAgent = {
	userId: string;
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
};
export type ContactRequestListResponse = PaginatedResponse<ContactRequest> & { scope: ContactRequestScope };

export type WebhookEndpoint = {
	id: string;
	yelloAgentUserId: string;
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
	targetAgentUserId: string;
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
	userId: string;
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

export type BillingSummary = {
	scope: { type: "personal" } | { type: "organization"; organizationId: string };
	enabled: boolean;
	available: boolean;
	plan: { id: string; name: string | null } | null;
	agents: { used: number; granted: number; remaining: number; unlimited: boolean } | null;
	webhooks: boolean;
};
