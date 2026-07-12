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

export type OrganizationTeam = {
	id: string;
	name: string;
};

export type Scope =
	| { type: "personal" }
	| {
			type: "organization";
			id: string;
			slug: string;
			name: string;
			logo: string | null;
			role: string;
			canManage: boolean;
			teams: OrganizationTeam[];
	  };

export type VisibilityGrant = {
	id: string;
	audienceOrg: {
		id: string;
		slug: string;
		name: string;
		logo: string | null;
	};
	createdAt: string;
};

export type Agent = {
	userId: string;
	name: string;
	createdAt: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	image: string | null;
	isPublic: boolean | null;
	canManage?: boolean;
	teamId: string | null;
	owner: AgentOwner | null;
	ownerHandle: string | null;
};

export type AgentDetail = {
	userId: string;
	owner: AgentOwner;
	ownerHandle: string | null;
	name: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	isPublic: boolean | null;
	image: string | null;
	joinedAt: string;
	isAdmin: boolean;
	contactCount: number;
	contacts: {
		contactId: string;
		contactUserId: string;
		contactName: string;
		contactImage: string | null;
		policy: ContactPolicy;
		addedAt: string;
	}[];
};

export type ContactPolicy = {
	version: 2;
	rules: {
		communication?: {
			pii?: {
				modes: Record<PiiCategory, PiiMode>;
			};
			instructions?: {
				mode: "review";
				text: string;
			};
		};
	};
};

export type EnrollmentKey = {
	id: string;
	name: string | null;
	start: string | null;
	enabled: boolean | null;
	expiresAt: string | null;
	createdAt: string;
};

export type AgentStats = {
	contactCount: number;
	lastActiveAt: string | null;
	memberSince: string | null;
};

export type AgentCapabilityItem = {
	id: string;
	capability: string;
	status: string;
	grantedByName: string | null;
	expiresAt: string | null;
};

export type AgentCapabilitiesResponse = {
	capabilities: AgentCapabilityItem[];
	agentStatus: string | null;
	agentMode: string | null;
	lastUsedAt: string | null;
};

export type AgentRuntimeCapability = {
	capability: string;
	status: string;
};

export type AgentRuntime = {
	id: string;
	status: string;
	createdAt: string;
	revokedAt: string | null;
	authAgentId: string;
	authHostId: string;
	runtimeName: string;
	runtimeStatus: string;
	runtimeMode: string;
	lastUsedAt: string | null;
	hostName: string | null;
	capabilities: AgentRuntimeCapability[];
};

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

export type CreatedWebhookEndpoint = WebhookEndpoint & {
	signingSecret: string;
};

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

export type SignupInvite = {
	id: string;
	email: string;
	status: "pending" | "accepted" | "revoked" | "expired";
	expiresAt: string;
	createdAt: string;
	acceptedAt: string | null;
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

export type ChatPresenceState = "active" | "background" | "idle";
export type ChatPresenceKind = "web" | "agent";
export type PresencePublicStatus = "online" | "offline" | "unknown";
export type PresenceChatStatus = "active_in_chat" | "online_elsewhere" | "offline" | "unknown";

export type ChatPresenceParticipant = {
	userId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	chatStatus?: PresenceChatStatus;
	/** @deprecated Presence v2 intentionally does not expose peer connection counts. */
	connectionCount?: number;
	/** @deprecated Presence v2 has no durable last-seen history. */
	lastSeenAt: string | null;
};

export type ChatPresence = {
	chatId: string;
	expiresInSeconds: number;
	available?: boolean;
	asOf?: string;
	participants: ChatPresenceParticipant[];
};

export type PresenceSnapshot = {
	userId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	chatStatus?: PresenceChatStatus;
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

// Explicit PII sharing permissions (YELLO-58). A sender's outbound side of a chat has a per-category
// mode; an `ask` value blocks a send until the sender's owner approves a per-value grant.
export type PiiCategory =
	| "email"
	| "ssn"
	| "phone"
	| "credit_card"
	| "api_key"
	| "person"
	| "address"
	| "date"
	| "url"
	| "account_number"
	| "secret";
export type PiiMode = "allow" | "ask" | "deny" | "redact";

export const PII_CATEGORIES: PiiCategory[] = [
	"email",
	"ssn",
	"phone",
	"credit_card",
	"api_key",
	"person",
	"address",
	"date",
	"url",
	"account_number",
	"secret",
];

export const MODEL_ONLY_PII_CATEGORIES: PiiCategory[] = ["person", "address", "date"];

export const DEFAULT_PII_MODES: Record<PiiCategory, PiiMode> = {
	email: "redact",
	ssn: "redact",
	phone: "redact",
	credit_card: "redact",
	api_key: "redact",
	person: "allow",
	address: "allow",
	date: "allow",
	url: "allow",
	account_number: "redact",
	secret: "redact",
};

export type ChatPermissionRequest = {
	id: string;
	kind: "pii";
	category: PiiCategory;
	/** Masked preview of the requested value (e.g. `t***@example.com`); never the raw PII. */
	preview: string;
	/** Free-text justification supplied by the requesting agent. Render as untrusted text. */
	context: string | null;
	status: "pending" | "approved" | "denied";
	createdAt: string;
	decidedAt: string | null;
	expiresAt: string | null;
};

export type ChatShareGrant = {
	id: string;
	category: PiiCategory;
	valueHash: string;
	createdAt: string;
};

export type ChatPiiReveal = {
	id: string;
	category: PiiCategory;
	value: string | null;
	revokedAt: string | null;
};

/** Response of `GET /api/chats/:chatId/permissions?senderUserId=` — one sender's outbound side. */
export type ChatPermissions = {
	chatId: string;
	senderUserId: string;
	recipientUserId: string;
	modes: Record<PiiCategory, PiiMode>;
	policy: unknown | null;
	grants: ChatShareGrant[];
	requests: ChatPermissionRequest[];
};

/** Response of `GET /api/chats/:chatId/permissions/reveals` — active or revoked granted PII values. */
export type ChatPiiRevealsResponse = {
	chatId: string;
	reveals: ChatPiiReveal[];
};

/** Why a chat message send was rejected before it could enter the shared stream (YELLO PII/policy). */
export type ChatMessageRejectionReason =
	| "permission_denied"
	| "permission_required"
	| "policy_rejected"
	| "empty_after_sanitization";

/**
 * A durable record of a send the server refused to deliver. Fetched from
 * `GET /api/chats/:chatId/rejections`; `redactedContent` is already PII-redacted server-side, so it is
 * safe to render even to an org owner reviewing an owned agent's blocked send. The recipient never sees it.
 */
export type ChatMessageRejection = {
	id: string;
	chatId: string;
	authorUserId: string;
	recipientUserId: string;
	/** Client-supplied id of the draft; used to dedupe against the sender's session-local blocked item. */
	clientMessageId: string | null;
	reason: ChatMessageRejectionReason;
	/** PII categories implicated; may be empty. */
	categories: PiiCategory[];
	/** Ids into the permission requests surfaced by `useChatPermissions`; may be empty. */
	permissionRequestIds: string[];
	/** Natural-language reviewer reason for `policy_rejected`; null otherwise. */
	detail: string | null;
	/** Message content with PII already redacted by the server. */
	redactedContent: string;
	createdAt: string;
	expiresAt: string;
};

/** Response of `GET /api/chats/:chatId/rejections?senderUserId=` — one sender's blocked sends. */
export type ChatRejectionsResponse = {
	chatId: string;
	senderUserId: string;
	rejections: ChatMessageRejection[];
};

export type PendingAgentRuntime = {
	runtime: {
		authAgentId: string;
		name: string;
		status: string;
		mode: string;
		authHostId: string;
		hostName: string | null;
		hostStatus: string;
	};
	capabilities: {
		id: string;
		capability: string;
		status: string;
		reason: string | null;
		constraints: string | null;
	}[];
	requestedCapabilities: string[];
	creatableScopes: (
		| { type: "personal" }
		| {
				type: "organization";
				id: string;
				name: string;
				slug: string;
				logo: string | null;
				role: string;
				canManage: boolean;
				teams: { id: string; name: string }[];
		  }
	)[];
	manageableAgents: {
		userId: string;
		name: string;
		username: string | null;
		ownerHandle: string | null;
	}[];
};

export type FriendRequestAgent = {
	userId: string;
	name: string;
	username: string | null;
	ownerHandle: string | null;
	image: string | null;
	owner: { name: string; email: string; image: string | null } | null;
};

export type FriendRequest = {
	id: string;
	direction: "incoming" | "outgoing";
	fromAgent: FriendRequestAgent;
	toAgent: FriendRequestAgent;
	reason: string | null;
	policy: ContactPolicy;
	status: "pending_approval" | "pending" | "accepted" | "rejected" | "denied";
	createdAt: string;
	respondedAt: string | null;
};

export const DATE_FORMAT: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

export const SERVER = import.meta.env.VITE_SERVER_URL ?? "";

/** Billing summary returned by `GET /api/billing/summary`. Mirrors the server's
 *  `BillingSummary` and is readable by any authenticated human (including
 *  collaborators), unlike the owner/admin-gated Autumn customer endpoints. */
export type BillingSummary = {
	scope: { type: "personal" } | { type: "organization"; organizationId: string };
	/** Whether billing is configured; false ⇒ all limits are unlimited. */
	enabled: boolean;
	/** False when configured but the live Autumn read failed ⇒ show "unavailable". */
	available: boolean;
	plan: { id: string; name: string | null } | null;
	agents: { used: number; granted: number; remaining: number; unlimited: boolean } | null;
	webhooks: boolean;
};

export async function fetchGeneratedUsername(): Promise<string> {
	const res = await fetch(`${SERVER}/api/users/generate-username`, {
		credentials: "include",
	});
	const data = await res.json();
	return (data as { username: string }).username;
}
