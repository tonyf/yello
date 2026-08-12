import {
	type Agent as CoreAgent,
	type AgentOwner as CoreAgentOwner,
	type Chat as CoreChat,
	type ContactPolicy as CoreContactPolicy,
	type ContactRequest as CoreContactRequest,
	type ContactRequestAgent as CoreContactRequestAgent,
	type PresenceSnapshotResponse as CorePresenceSnapshotResponse,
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

export type Agent = CoreAgent;

export type AgentDetail = Agent & {
	joinedAt: string;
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

export type Chat = CoreChat;
/** Client-composed presentation data; these fields are never part of the chat HTTP entity. */
export type ChatDetail = CoreChat & {
	agentAName?: string;
	agentAUsername?: string | null;
	agentBName?: string;
	agentBUsername?: string | null;
	writeEligibility?: { allowed: boolean; scope?: string | null; reason?: string | null };
};
export type PresenceSnapshotResponse = CorePresenceSnapshotResponse;

// Explicit PII sharing permissions (YELLO-58). A sender's outbound side of a chat has a per-category
// mode; an `ask` value blocks a send until the sender's owner approves a per-value grant.
export type ChatPermissionRequest = {
	id: string;
	category: PiiCategory;
	/** Masked preview of the requested value (e.g. `t***@example.com`); never the raw PII. */
	preview: string;
	/** Free-text justification supplied by the requesting agent. Render as untrusted text. */
	context: string | null;
	status: "pending" | "approved" | "denied" | "expired";
	createdAt: string;
	decidedAt: string | null;
	expiresAt: string | null;
};

/** Item of `GET /api/chats/:chatId/grants` — `value` is decrypted for active grants, null when revoked. */
export type ChatShareGrant = {
	id: string;
	fromAgentId: string;
	toAgentId: string;
	category: PiiCategory;
	valueHash: string;
	value: string | null;
	createdAt: string;
	revokedAt: string | null;
};

/** Response of `GET /api/chats/:chatId/policies/:agentId` — one sender's outbound side. */
export type ChatPolicyModes = {
	chatId: string;
	senderAgentId: string;
	recipientAgentId: string;
	policy: unknown | null;
	modes: Record<PiiCategory, PiiMode>;
};

export type ContactRequestAgent = CoreContactRequestAgent;
export type ContactRequest = CoreContactRequest;

export const DATE_FORMAT: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

export const SERVER = import.meta.env.VITE_SERVER_URL ?? "";

export async function fetchGeneratedUsername(): Promise<string> {
	const res = await api.agents["generate-username"].$get();
	const data = await res.json();
	return (data as { username: string }).username;
}
