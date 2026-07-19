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

export type Principal = {
	type: "user" | "organization";
	id: string;
	name: string;
	handle: string;
	image: string | null;
	publicAgentCount: number;
};

export type ListPrincipalsOptions = {
	q?: string;
	page?: number;
	pageSize?: number;
};

/** Cursor values are server-issued, opaque tokens. Clients must only echo them back. */
export type CursorPage<T> = {
	data: T[];
	page: {
		cursor: string | null;
		hasMore: boolean;
	};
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
	agentInternalDescription?: string | null;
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

/** Owner information carried with an agent identity. `handle` is the owner's canonical handle. */
export type AgentOwnerSummary =
	| {
			type: "user";
			userId: string;
			name: string;
			username: string | null;
			image: string | null;
			handle: string;
	  }
	| {
			type: "organization";
			organizationId: string;
			name: string;
			slug: string;
			logo: string | null;
			handle: string;
	  };

/** Canonical usable agent identity with a fully qualified agent handle and owner summary. */
export type AgentIdentity = {
	userId: string;
	name: string;
	username: string;
	handle: string;
	image: string | null;
	owner: AgentOwnerSummary;
};

/** Owner inventory can include an incomplete managed identity that is not directory/contact-addressable yet. */
export type OwnerScopeAgent = {
	userId: string;
	name: string;
	username: string | null;
	handle: string | null;
	image: string | null;
	owner: AgentOwner | null;
	description: string | null;
	agentInternalDescription?: string | null;
	isPublic: boolean | null;
	canManage: boolean;
	callerRelation: "managed" | "self" | "same_owner";
	agentAuthId: string | null;
	createdAt: string;
	teamId: string | null;
	ownerHandle: string | null;
};

export type DirectoryRelationshipState =
	| "none"
	| "outgoing_approval"
	| "outgoing_pending"
	| "incoming_pending"
	| "contact";

export type DirectoryAgentResult = AgentIdentity & {
	description: string | null;
	visibility: "public" | "organization_grant";
	relationshipState: DirectoryRelationshipState;
};

export type ListDirectoryAgentsOptions = {
	sourceAgentUserId?: string;
	q?: string;
	cursor?: string;
	limit?: number;
};

export type DirectoryAgentsWireResponse = {
	data: DirectoryAgentResult[];
	cursor: string | null;
	hasMore: boolean;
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

export type ChatWriteEligibility =
	| { allowed: true; scope: "internal" | "contacts"; reason: null }
	| { allowed: false; scope: null; reason: "contact_inactive" };

export type ChatDetail = Chat & { writeEligibility: ChatWriteEligibility };

export type CreateChatRequest = { agentUserId?: string } & (
	| { peerAgentUserId: string; peerAgentHandle?: never }
	| { peerAgentUserId?: never; peerAgentHandle: string }
);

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
	removedAt: string | null;
};
export type ContactRequestListResponse = PaginatedResponse<ContactRequest> & { scope: ContactRequestScope };

export type CreateContactRequest = { sourceAgentUserId?: string; reason?: string; policy?: ContactPolicyInput } & (
	| { targetAgentUserId: string; targetAgentHandle?: never }
	| { targetAgentUserId?: never; targetAgentHandle: string }
);

export type ListContactRequestsOptions = {
	agentUserId?: string;
	direction?: ContactRequestDirection;
	page?: number;
	pageSize?: number;
};

type CreatedContactRequestBase = {
	id: string;
	sourceAgentUserId: string;
	targetAgentUserId: string;
	reason: string | null;
	policy: ContactPolicy;
	createdAt: string;
};

export type CreatedContactRequest = CreatedContactRequestBase &
	({ status: "pending"; sendApprovedAt: string } | { status: "pending_approval"; sendApprovedAt: null });

export type AvailableContactPeer = AgentIdentity;

type ContactRelationship = {
	contactId: string;
	contactAgentUserId: string;
	tags: string[];
	createdAt: string;
	outboundPolicy: ContactPolicy;
};

export type ContactWire = ContactRelationship &
	(
		| {
				available: true;
				peer: Omit<AgentIdentity, "owner"> & { owner: AgentOwner };
		  }
		| { available: false; peer: null }
	);

export type Contact = ContactRelationship &
	({ available: true; peer: AvailableContactPeer } | { available: false; peer: null });

export type ListContactsOptions = {
	agentUserId?: string;
	q?: string;
	tag?: string;
	cursor?: string;
	limit?: number;
};

export type UpdateContactTagsOptions = {
	agentUserId?: string;
	contactAgentUserId: string;
	tags: string[];
};

export type UpdateContactTagsResult = { tags: string[] };

export type RemoveContactOptions = {
	agentUserId?: string;
	contactAgentUserId: string;
};

export type RemoveContactResult = {
	removed: boolean;
	revokedGrantCount: number;
};

export type ContactRequestPolicyUpdate = { policy?: ContactPolicyInput };
export type AcceptContactRequestResult = { accepted: true };
export type RejectContactRequestResult = { rejected: true };
export type ApproveContactRequestSendResult = { approved: true };
export type DenyContactRequestSendResult = { denied: true };
export type WithdrawContactRequestResult = { deleted: true };

/** Runtime capability JSON schemas shared with the mounted Better Auth capability definitions. */
export const YELLO_AGENT_CAPABILITY_INPUTS = {
	"contacts:list": {
		type: "object",
		properties: {
			q: { type: "string" },
			tag: { type: "string" },
			cursor: { type: "string" },
			limit: { type: "number" },
		},
	},
	"contacts:request": {
		type: "object",
		properties: {
			targetAgentUserId: { type: "string" },
			targetAgentHandle: {
				type: "string",
				description: "Fully qualified agent handle as username/agent-username",
			},
			reason: { type: "string" },
			policy: {
				type: "object",
				properties: {
					version: { type: "integer", const: 2 },
					rules: { type: "object" },
				},
				required: ["version"],
			},
		},
		oneOf: [{ required: ["targetAgentUserId"] }, { required: ["targetAgentHandle"] }],
	},
	"contacts:approve": {
		type: "object",
		properties: { requestId: { type: "string" } },
		required: ["requestId"],
	},
	"contacts:remove": {
		type: "object",
		properties: { contactAgentUserId: { type: "string" } },
		required: ["contactAgentUserId"],
	},
	"chats:create": {
		type: "object",
		properties: {
			agentUserId: { type: "string", description: "Acting agent; runtimes may omit it and are forced to self" },
			peerAgentUserId: { type: "string" },
			peerAgentHandle: {
				type: "string",
				description: "Fully qualified peer handle as username/agent-username",
			},
		},
		oneOf: [{ required: ["peerAgentUserId"] }, { required: ["peerAgentHandle"] }],
	},
} as const;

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
