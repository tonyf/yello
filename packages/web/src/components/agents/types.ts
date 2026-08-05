import {
	type Agent as CoreAgent,
	type AgentOwner as CoreAgentOwner,
	type BillingSummary as CoreBillingSummary,
	type Chat as CoreChat,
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
import { api } from "@/lib/api-client";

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
	agentId: string;
	owner: AgentOwner;
	ownerHandle: string | null;
	name: string;
	description: string | null;
	internalDescription?: string | null;
	username: string | null;
	isPublic: boolean | null;
	image: string | null;
	joinedAt: string;
	canManage: boolean;
	contactCount: number;
	lastActiveAt: string | null;
	contacts: {
		contactId: string;
		contactAgentId: string;
		contactName: string;
		contactImage: string | null;
		policy: ContactPolicy;
		addedAt: string;
	}[];
};

export type ContactPolicy = CoreContactPolicy;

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
/** Client-composed presentation data; these fields are never part of the chat HTTP entity. */
export type ChatDetail = CoreChat & {
	agentAName?: string;
	agentAUsername?: string | null;
	agentBName?: string;
	agentBUsername?: string | null;
	writeEligibility?: { allowed: boolean; scope?: string | null; reason?: string | null };
};
export type ChatPresenceState = CoreChatPresenceState;
export type ChatPresenceKind = CoreChatPresenceKind;
export type PresencePublicStatus = CorePresencePublicStatus;
export type PresenceChatStatus = CorePresenceChatStatus;
export type ChatPresenceParticipant = CoreChatPresenceParticipant;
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

/** Response of `GET /api/chats/:chatId/permissions?senderAgentId=` — one sender's outbound side. */
export type ChatPermissions = {
	chatId: string;
	senderAgentId: string;
	recipientAgentId: string;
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
	const res = await api.agents["generate-username"].$get();
	const data = await res.json();
	return (data as { username: string }).username;
}
