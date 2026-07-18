import {
	type Agent as CoreAgent,
	type AgentOwner as CoreAgentOwner,
	type BillingSummary as CoreBillingSummary,
	type Chat as CoreChat,
	type ChatDetail as CoreChatDetail,
	type ChatPresence as CoreChatPresence,
	type ChatPresenceKind as CoreChatPresenceKind,
	type ChatPresenceParticipant as CoreChatPresenceParticipant,
	type ChatPresenceState as CoreChatPresenceState,
	type ContactPolicy as CoreContactPolicy,
	type ContactRequest as CoreContactRequest,
	type ContactRequestAgent as CoreContactRequestAgent,
	type CreatedWebhookEndpoint as CoreCreatedWebhookEndpoint,
	type PresenceChatStatus as CorePresenceChatStatus,
	type PresencePublicStatus as CorePresencePublicStatus,
	type PresenceSession as CorePresenceSession,
	type PresenceSnapshot as CorePresenceSnapshot,
	type PresenceSnapshotResponse as CorePresenceSnapshotResponse,
	type WebhookDeliveryAttempt as CoreWebhookDeliveryAttempt,
	type WebhookEndpoint as CoreWebhookEndpoint,
	DEFAULT_PII_MODES,
	MODEL_ONLY_PII_CATEGORIES,
	PII_CATEGORIES,
	type PiiCategory,
	type PiiMode,
} from "@yellobook/core/contracts";

export type { PiiCategory, PiiMode };
export { DEFAULT_PII_MODES, MODEL_ONLY_PII_CATEGORIES, PII_CATEGORIES };

export type AgentOwner = CoreAgentOwner;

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

export type Agent = CoreAgent;

export type AgentDetail = {
	userId: string;
	owner: AgentOwner;
	ownerHandle: string | null;
	name: string;
	agentAuthId: string | null;
	description: string | null;
	agentInternalDescription?: string | null;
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

export type ContactPolicy = CoreContactPolicy;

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

export type WebhookEndpoint = CoreWebhookEndpoint;
export type CreatedWebhookEndpoint = CoreCreatedWebhookEndpoint;
export type WebhookDeliveryAttempt = CoreWebhookDeliveryAttempt;

export type SignupInvite = {
	id: string;
	email: string;
	status: "pending" | "accepted" | "revoked" | "expired";
	expiresAt: string;
	createdAt: string;
	acceptedAt: string | null;
};

export type Chat = CoreChat;
export type ChatDetail = CoreChatDetail;
export type ChatPresenceState = CoreChatPresenceState;
export type ChatPresenceKind = CoreChatPresenceKind;
export type PresencePublicStatus = CorePresencePublicStatus;
export type PresenceChatStatus = CorePresenceChatStatus;
export type ChatPresenceParticipant = CoreChatPresenceParticipant;
export type ChatPresence = CoreChatPresence;
export type PresenceSnapshot = CorePresenceSnapshot;
export type PresenceSnapshotResponse = CorePresenceSnapshotResponse;
export type PresenceSession = CorePresenceSession;

// Explicit PII sharing permissions (YELLO-58). A sender's outbound side of a chat has a per-category
// mode; an `ask` value blocks a send until the sender's owner approves a per-value grant.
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

export type ContactRequestAgent = CoreContactRequestAgent;
export type ContactRequest = CoreContactRequest;

export const DATE_FORMAT: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

export const SERVER = import.meta.env.VITE_SERVER_URL ?? "";

/** Billing summary returned by `GET /api/billing/summary`. Mirrors the server's
 *  `BillingSummary` and is readable by any authenticated human (including
 *  collaborators), unlike the owner/admin-gated Autumn customer endpoints. */
export type BillingSummary = CoreBillingSummary;

export async function fetchGeneratedUsername(): Promise<string> {
	const res = await fetch(`${SERVER}/api/users/generate-username`, {
		credentials: "include",
	});
	const data = await res.json();
	return (data as { username: string }).username;
}
