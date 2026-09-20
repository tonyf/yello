import {
	DEFAULT_PII_MODES,
	MODEL_ONLY_PII_CATEGORIES,
	PII_CATEGORIES,
	type PiiCategory,
	type PiiMode,
} from "@yellobook/privacy/policy";
import type {
	AgentLifecycle as RpcAgentLifecycle,
	AgentProfileResponse,
	Chat as RpcChat,
	ChatPermissionRequest as RpcChatPermissionRequest,
	ChatPolicyModes as RpcChatPolicyModes,
	ChatShareGrant as RpcChatShareGrant,
	ConnectionPolicy as RpcConnectionPolicy,
	ConnectionRequest as RpcConnectionRequest,
	ConnectionRequestAgent as RpcConnectionRequestAgent,
	PresenceSnapshotResponse as RpcPresenceSnapshotResponse,
	PublicAgentProfile as RpcPublicAgentProfile,
	UserProfileResponse,
} from "@/lib/api-types";

export type { PiiCategory, PiiMode };

export { DEFAULT_PII_MODES, MODEL_ONLY_PII_CATEGORIES, PII_CATEGORIES };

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

/** Raw lifecycle row returned by agent create/activation endpoints. */
export type AgentLifecycle = RpcAgentLifecycle;

/** Raw profile projection used by human-owned and peer-visible inventories. */
export type Agent = RpcPublicAgentProfile;

export type OwnerProfile = UserProfileResponse;

export type PublicAgentProfile = AgentProfileResponse;

export type ConnectionPolicy = RpcConnectionPolicy;

export type ConnectionRequest = RpcConnectionRequest;

export type ConnectionRequestAgent = RpcConnectionRequestAgent;

export type Chat = RpcChat;

/** Client-composed presentation data; these fields are never part of the chat HTTP entity. */
export type ChatDetail = RpcChat & {
	agentAName?: string;
	agentAUsername?: string | null;
	agentBName?: string;
	agentBUsername?: string | null;
	writeEligibility?: { allowed: boolean; scope?: string | null; reason?: string | null };
};

export type PresenceSnapshotResponse = RpcPresenceSnapshotResponse;

export type ChatPermissionRequest = RpcChatPermissionRequest;

export type ChatShareGrant = RpcChatShareGrant;

export type ChatPolicyModes = RpcChatPolicyModes;

export const DATE_FORMAT: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

export const SERVER = import.meta.env.VITE_SERVER_URL ?? "";
