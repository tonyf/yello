import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PaginatedResponse } from "@yellobook/core/contracts";
import {
	type Agent,
	type AgentCapabilitiesResponse,
	type AgentDetail,
	type AgentRuntime,
	type AgentStats,
	type BillingSummary,
	type Chat,
	type ChatPermissions,
	type ChatPiiRevealsResponse,
	type ChatPresence,
	type ChatPresenceState,
	type ChatRejectionsResponse,
	type ContactPolicy,
	type CreatedWebhookEndpoint,
	type EnrollmentKey,
	type FriendRequest,
	type OrganizationTeam,
	type PendingAgentRuntime,
	type PiiCategory,
	type PiiMode,
	type Scope,
	SERVER,
	type SignupInvite,
	type VisibilityGrant,
	type WebhookDeliveryAttempt,
	type WebhookEndpoint,
} from "@/components/agents/types";
import { authClient } from "@/lib/auth-client";
import type { ChatMessageSignature, S2ChatAccess, S2ChatAccessMode, SendChatMessageResult } from "@/lib/s2-chat";

type CreateChatResponse = {
	id: string;
	userAId: string;
	userBId: string;
	createdAt: string;
	created: boolean;
};

export type OwnerProfile = {
	profile:
		| {
				type: "user";
				name: string;
				username: string;
				image: string | null;
				memberSince: string;
		  }
		| {
				type: "organization";
				name: string;
				slug: string;
				logo: string | null;
				memberSince: string;
		  };
	agents: Array<{
		userId: string;
		name: string;
		description: string | null;
		username: string | null;
		isPublic: boolean | null;
		image: string | null;
	}>;
};

export type PublicAgentProfile = {
	agent: OwnerProfile["agents"][number] & {
		memberSince: string;
	};
	owner:
		| {
				type: "user";
				userId: string;
				name: string;
				username: string | null;
				image: string | null;
				handle: string | null;
		  }
		| {
				type: "organization";
				organizationId: string;
				name: string;
				slug: string;
				logo: string | null;
				handle: string | null;
		  };
	stats: {
		activity: "active_now" | "active_recently" | "inactive";
		contactCount: number;
		memberSince: string;
	};
	viewer: {
		canManage: boolean;
		sharedWithViewerOrg: boolean;
	};
};

export type OrganizationDetails = {
	id: string;
	name: string;
	slug: string;
	logo?: string | null;
	createdAt: Date | string;
	members: Array<{
		id: string;
		userId: string;
		role: string;
		createdAt: Date | string;
		user: {
			id: string;
			name: string;
			email: string;
			image?: string | null;
		};
	}>;
	invitations: Array<{
		id: string;
		email: string;
		role: string;
		status?: string | null;
		expiresAt: Date | string;
		createdAt?: Date | string;
	}>;
	teams?: OrganizationTeam[];
};

export type CreateAgentOwner = { type: "user" } | { type: "organization"; organizationId: string; teamId?: string };

export class ApiRequestError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "ApiRequestError";
	}
}

export function isApiRequestError(error: unknown, status?: number): error is ApiRequestError {
	if (error instanceof ApiRequestError) {
		return status === undefined || error.status === status;
	}
	return (
		typeof error === "object" &&
		error !== null &&
		"status" in error &&
		typeof (error as { status?: unknown }).status === "number" &&
		(status === undefined || (error as { status: number }).status === status)
	);
}

function ownerHandle(owner: Agent["owner"] | PublicAgentProfile["owner"] | undefined | null) {
	if (!owner) return null;
	if (typeof owner.handle === "string" && owner.handle) return owner.handle;
	return owner.type === "organization" ? owner.slug : (owner.username ?? null);
}

function normalizeAgent(agent: Agent): Agent {
	return {
		...agent,
		ownerHandle: agent.ownerHandle ?? ownerHandle(agent.owner),
	};
}

// ---------------------------------------------------------------------------
// Query Keys
// ---------------------------------------------------------------------------

export const queryKeys = {
	agents: {
		list: () => ["agents", "list"] as const,
		detail: (userId: string, viewerId?: string) =>
			viewerId
				? (["agents", "detail", userId, "viewer", viewerId] as const)
				: (["agents", "detail", userId] as const),
		stats: (userId: string, viewerId?: string) =>
			viewerId ? (["agents", "stats", userId, "viewer", viewerId] as const) : (["agents", "stats", userId] as const),
		capabilities: (userId: string, viewerId?: string) =>
			viewerId
				? (["agents", "capabilities", userId, "viewer", viewerId] as const)
				: (["agents", "capabilities", userId] as const),
		runtimes: (userId: string, viewerId?: string) =>
			viewerId
				? (["agents", "runtimes", userId, "viewer", viewerId] as const)
				: (["agents", "runtimes", userId] as const),
		pendingRuntime: (authAgentId: string) => ["agents", "pendingRuntime", authAgentId] as const,
		visibilityGrants: (userId: string) => ["agents", "visibilityGrants", userId] as const,
	},
	scopes: {
		me: (viewerId?: string) =>
			viewerId ? (["scopes", "me", "viewer", viewerId] as const) : (["scopes", "me"] as const),
	},
	organizations: {
		detail: (slug: string, viewerId?: string) =>
			viewerId
				? (["organization", "detail", slug, "viewer", viewerId] as const)
				: (["organization", "detail", slug] as const),
	},
	profiles: {
		detail: (handle: string) => ["profiles", "detail", handle] as const,
		agent: (handle: string, username: string) => ["profiles", "agent", handle, username] as const,
	},
	enrollmentKeys: {
		list: (orgId: string) => ["enrollmentKeys", "list", orgId] as const,
	},
	chats: {
		list: () => ["chats", "list"] as const,
		detail: (chatId: string) => ["chats", "detail", chatId] as const,
		s2Access: (chatId: string, mode: S2ChatAccessMode) => ["chats", "s2Access", chatId, mode] as const,
		presence: (chatId: string) => ["chats", "presence", chatId] as const,
		permissions: (chatId: string, senderUserId: string) => ["chats", "permissions", chatId, senderUserId] as const,
		piiReveals: (chatId: string) => ["chats", "piiReveals", chatId] as const,
		rejections: (chatId: string, senderUserId: string) => ["chats", "rejections", chatId, senderUserId] as const,
	},
	friendRequests: {
		list: (direction: string) => ["friendRequests", "list", direction] as const,
	},
	webhookEndpoints: {
		list: (agentUserId: string) => ["webhookEndpoints", "list", agentUserId] as const,
		deliveryAttempts: (endpointId: string) => ["webhookEndpoints", "deliveryAttempts", endpointId] as const,
	},
	signupInvites: {
		list: () => ["signupInvites", "list"] as const,
	},
	username: {
		generate: () => ["username", "generate"] as const,
	},
	billing: {
		summary: (scope: string) => ["billing", "summary", scope] as const,
	},
	presence: {
		snapshots: (userIds: readonly string[], chatId: string | null) =>
			["presence", "snapshots", chatId ?? "", userIds.join(",")] as const,
	},
};

// ---------------------------------------------------------------------------
// Query Hooks
// ---------------------------------------------------------------------------

export function useAgents({ enabled = true, viewerId }: { enabled?: boolean; viewerId?: string } = {}) {
	return useQuery<Agent[]>({
		queryKey: viewerId ? [...queryKeys.agents.list(), "viewer", viewerId] : queryKeys.agents.list(),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agents");
			}
			const response = (await res.json()) as Partial<PaginatedResponse<Agent>>;
			if (!Array.isArray(response.data) || !response.pagination) throw new Error("Invalid agents response");
			return response.data.map((agent) => normalizeAgent(agent));
		},
		enabled,
	});
}

export function useMeScopes(viewerId: string | undefined) {
	return useQuery<{ scopes: Scope[] }>({
		queryKey: queryKeys.scopes.me(viewerId),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/me/scopes`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load scopes");
			}
			const data = (await res.json()) as { scopes: Scope[] };
			return {
				scopes: data.scopes.map((scope) =>
					scope.type === "organization" ? { ...scope, teams: scope.teams ?? [] } : scope,
				),
			};
		},
		enabled: !!viewerId,
	});
}

export function useOrganizationDetails(slug: string, viewerId: string | undefined, enabled = true) {
	return useQuery<OrganizationDetails>({
		queryKey: queryKeys.organizations.detail(slug, viewerId),
		queryFn: async () => {
			const { data, error } = await authClient.organization.getFullOrganization({
				query: { organizationSlug: slug, membersLimit: 100 },
			});
			if (error || !data) {
				throw new Error(error?.message ?? "Failed to load organization");
			}
			return data as OrganizationDetails;
		},
		enabled: enabled && !!slug && !!viewerId,
		retry: false,
	});
}

export function useBillingSummary(scope = "personal") {
	return useQuery<BillingSummary>({
		queryKey: queryKeys.billing.summary(scope),
		queryFn: async () => {
			const params = new URLSearchParams();
			if (scope) params.set("scope", scope);
			const res = await fetch(`${SERVER}/api/billing/summary?${params.toString()}`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load billing summary");
			}
			return res.json();
		},
	});
}

export function useAgentDetail(userId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentDetail>({
		queryKey: queryKeys.agents.detail(userId ?? "", viewerId),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${userId}/detail`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent");
			}
			return res.json();
		},
		enabled: !!userId && !!viewerId,
	});
}

export function useEnrollmentKeys(orgId: string | undefined) {
	return useQuery<EnrollmentKey[]>({
		queryKey: queryKeys.enrollmentKeys.list(orgId ?? ""),
		queryFn: async () => {
			const { data } = await authClient.apiKey.list({
				query: {
					configId: "agent-enrollment",
					organizationId: orgId as string,
				},
			});
			return (data?.apiKeys as unknown as EnrollmentKey[]) ?? [];
		},
		enabled: !!orgId,
	});
}

export function useAgentStats(userId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentStats>({
		queryKey: queryKeys.agents.stats(userId ?? "", viewerId),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${userId}/stats`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent stats");
			return res.json();
		},
		enabled: !!userId && !!viewerId,
	});
}

export function useAgentCapabilities(userId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentCapabilitiesResponse>({
		queryKey: queryKeys.agents.capabilities(userId ?? "", viewerId),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${userId}/capabilities`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent capabilities");
			return res.json();
		},
		enabled: !!userId && !!viewerId,
	});
}

export function usePendingAgentRuntime(authAgentId: string | undefined) {
	return useQuery<PendingAgentRuntime>({
		queryKey: queryKeys.agents.pendingRuntime(authAgentId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/pending?authAgentId=${authAgentId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load runtime request");
			}
			return res.json();
		},
		enabled: !!authAgentId,
	});
}

export function useAgentRuntimes(userId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentRuntime[]>({
		queryKey: queryKeys.agents.runtimes(userId ?? "", viewerId),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/by-agent/${userId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent runtimes");
			}
			return res.json();
		},
		enabled: !!userId && !!viewerId,
	});
}

export class RuntimeApprovalError extends Error {
	constructor(
		message: string,
		readonly canRollbackNewAgent: boolean,
	) {
		super(message);
		this.name = "RuntimeApprovalError";
	}
}

export function useApproveAgentRuntime() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			authAgentId: string;
			userCode: string;
			yelloAgentUserId: string;
			capabilities: string[];
		}) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/approve`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new RuntimeApprovalError(
					(err as { error?: string; message?: string }).error ??
						(err as { message?: string }).message ??
						"Failed to approve runtime",
					(err as { canRollbackNewAgent?: boolean }).canRollbackNewAgent === true,
				);
			}
			return res.json();
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.authAgentId) });
		},
	});
}

export function useDenyAgentRuntime() {
	return useMutation({
		mutationFn: async (body: {
			authAgentId: string;
			userCode: string;
			yelloAgentUserId?: string;
			reason?: string;
		}) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/deny`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(
					(err as { error?: string; message?: string }).error ??
						(err as { message?: string }).message ??
						"Failed to deny runtime",
				);
			}
			return res.json();
		},
	});
}

export function useRevokeAgentRuntime(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (runtimeLinkId: string) => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/${runtimeLinkId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke runtime");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.runtimes(agentUserId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.capabilities(agentUserId) });
		},
	});
}

export function useGeneratedUsername(enabled: boolean) {
	return useQuery<string>({
		queryKey: queryKeys.username.generate(),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/generate-username`, {
				credentials: "include",
			});
			const data = await res.json();
			return (data as { username: string }).username;
		},
		enabled,
		staleTime: 0,
	});
}

export function useProfile(
	handle: string | undefined,
	{ enabled = true, viewerId }: { enabled?: boolean; viewerId?: string } = {},
) {
	return useQuery<OwnerProfile>({
		queryKey: [...queryKeys.profiles.detail(handle ?? ""), "viewer", viewerId ?? "anonymous"],
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/profiles/${handle}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load profile");
			}
			return res.json();
		},
		enabled: enabled && !!handle,
	});
}

export function useAgentProfile(
	handle: string | undefined,
	username: string | undefined,
	{ enabled = true, viewerId }: { enabled?: boolean; viewerId?: string } = {},
) {
	return useQuery<PublicAgentProfile>({
		queryKey: [...queryKeys.profiles.agent(handle ?? "", username ?? ""), "viewer", viewerId ?? "anonymous"],
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/profiles/${handle}/${username}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent profile");
			}
			return res.json();
		},
		enabled: enabled && !!handle && !!username,
	});
}

// ---------------------------------------------------------------------------
// Mutation Hooks
// ---------------------------------------------------------------------------

export function useCreateAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			agentName: string;
			description?: string;
			username?: string;
			isPublic?: boolean;
			owner: CreateAgentOwner;
		}) => {
			const res = await fetch(`${SERVER}/api/users`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new ApiRequestError((err as { error?: string }).error ?? "Failed to create agent", res.status);
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
		},
	});
}

export function useUpdateAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			userId,
			patch,
		}: {
			userId: string;
			patch: {
				name?: string;
				username?: string;
				description?: string;
				isPublic?: boolean;
				teamId?: string | null;
			};
		}) => {
			const patchRes = await fetch(`${SERVER}/api/users/${userId}`, {
				method: "PATCH",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(patch),
			});
			if (!patchRes.ok) {
				const err = await patchRes.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update");
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
			qc.invalidateQueries({
				queryKey: queryKeys.agents.detail(variables.userId),
			});
		},
	});
}

export function useRemoveAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (userId: string) => {
			const res = await fetch(`${SERVER}/api/users/${userId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove agent");
			}
			return userId;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
		},
	});
}

export function useCreateEnrollmentKey(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (name?: string) => {
			const { data, error } = await authClient.apiKey.create({
				configId: "agent-enrollment",
				organizationId: orgId,
				name: name || undefined,
			});
			if (error) {
				throw new Error((error as { message?: string }).message ?? "Failed to create key");
			}
			return data?.key ?? null;
		},
		onSuccess: () => {
			qc.invalidateQueries({
				queryKey: queryKeys.enrollmentKeys.list(orgId),
			});
		},
	});
}

export function useRevokeEnrollmentKey(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (keyId: string) => {
			const { error } = await authClient.apiKey.delete({
				configId: "agent-enrollment",
				keyId,
			});
			if (error) {
				throw new Error((error as { message?: string }).message ?? "Failed to revoke key");
			}
		},
		onSuccess: () => {
			qc.invalidateQueries({
				queryKey: queryKeys.enrollmentKeys.list(orgId),
			});
		},
	});
}

// ---------------------------------------------------------------------------
// Chat Hooks
// ---------------------------------------------------------------------------

export function useChats(
	targetUserId?: string,
	{ enabled = true, viewerId }: { enabled?: boolean; viewerId?: string } = {},
) {
	return useQuery<Chat[]>({
		queryKey: [
			...queryKeys.chats.list(),
			...(targetUserId ? [targetUserId] : []),
			...(viewerId ? ["viewer", viewerId] : []),
		],
		queryFn: async () => {
			const params = new URLSearchParams();
			if (targetUserId) params.set("targetUserId", targetUserId);
			const query = params.toString();
			const res = await fetch(`${SERVER}/api/chats${query ? `?${query}` : ""}`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load chats");
			}
			const response = (await res.json()) as Partial<PaginatedResponse<Chat>>;
			if (!Array.isArray(response.data) || !response.pagination) throw new Error("Invalid chats response");
			return response.data;
		},
		enabled,
	});
}

export function useChatDetail(chatId: string | undefined) {
	return useQuery<Chat>({
		queryKey: queryKeys.chats.detail(chatId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load chat");
			return res.json();
		},
		enabled: !!chatId,
	});
}

export function useCreateChat() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { userAId?: string; userAHandle?: string; userBId?: string; userBHandle?: string }) => {
			const res = await fetch(`${SERVER}/api/chats`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create chat");
			}
			return res.json() as Promise<CreateChatResponse>;
		},
		onSuccess: (chat) => {
			qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
			qc.invalidateQueries({ queryKey: queryKeys.chats.detail(chat.id) });
		},
	});
}

export function useDeleteChat() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (chatId: string) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to delete chat");
			}
			return res.json() as Promise<{ id: string; deleted: boolean }>;
		},
		onSuccess: (_data, chatId) => {
			qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
			qc.removeQueries({ queryKey: queryKeys.chats.detail(chatId) });
			qc.removeQueries({ queryKey: ["chats", "s2Access", chatId] });
		},
	});
}

export function useChatS2Access(chatId: string | undefined, mode: S2ChatAccessMode) {
	return useQuery<S2ChatAccess>({
		queryKey: queryKeys.chats.s2Access(chatId ?? "", mode),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/s2-access`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load S2 chat access");
			}
			return res.json();
		},
		enabled: !!chatId,
		staleTime: 60_000,
		gcTime: 0,
	});
}

export function useChatPresence(chatId: string | undefined, enabled = true) {
	return useQuery<ChatPresence>({
		queryKey: queryKeys.chats.presence(chatId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/presence`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load chat presence");
			}
			return res.json();
		},
		enabled: !!chatId && enabled,
		refetchInterval: 60_000,
	});
}

export function useUpdateChatPresence(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { clientId: string; kind?: "web" | "agent"; state?: ChatPresenceState }) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/presence`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update chat presence");
			}
			return res.json() as Promise<ChatPresence>;
		},
		onSuccess: (presence) => {
			qc.setQueryData(queryKeys.chats.presence(presence.chatId), presence);
		},
	});
}

export function useClearChatPresence(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (clientId: string) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/presence/${encodeURIComponent(clientId)}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to clear chat presence");
			}
			return res.json() as Promise<{ chatId: string; clientId: string; cleared: boolean }>;
		},
		onSuccess: (_data, _clientId) => {
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.presence(chatId) });
			}
		},
	});
}

export function useUpdateChatReadCursor(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { lastReadSeqNum: number }) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/read-cursor`, {
				method: "PUT",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update read cursor");
			}
			return res.json() as Promise<{ chatId: string; userId: string; lastReadSeqNum: number }>;
		},
		onSuccess: () => {
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId) });
			}
		},
	});
}

export function useSignChatMessage(chatId: string) {
	return useMutation({
		mutationFn: async (body: { clientMessageId: string; content: string }) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/message-signature`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to sign message");
			}
			return res.json() as Promise<ChatMessageSignature>;
		},
	});
}

/** A permission request preview inlined in a `permission_required` send rejection (403) body. */
export type ChatSendRejectedRequest = {
	id: string;
	kind: string;
	category: PiiCategory;
	preview: string;
	status: string;
};

/** Parsed body of a rejected `POST /chats/:chatId/messages` response. `error` is always present. */
export type ChatSendErrorBody = {
	error: string;
	requests?: ChatSendRejectedRequest[];
	categories?: PiiCategory[];
	retryable?: boolean;
};

/**
 * Thrown by `useSendChatMessage` when the server refuses a send. Carries the HTTP `status` and parsed
 * `body` so callers can distinguish a structured permission/policy rejection (which becomes an inline
 * "blocked" thread item) from a transient failure (toast only). `.message` mirrors the server's `error`
 * string for backward-compatible toast usage.
 */
export class ChatSendError extends Error {
	readonly status: number;
	readonly body: ChatSendErrorBody;
	constructor(status: number, body: ChatSendErrorBody) {
		super(body.error || "Failed to send message");
		this.name = "ChatSendError";
		this.status = status;
		this.body = body;
	}
}

export function useSendChatMessage(chatId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { content: string; clientMessageId?: string }) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/messages`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const parsed = (await res.json().catch(() => ({}))) as Partial<ChatSendErrorBody>;
				throw new ChatSendError(res.status, {
					error: parsed.error ?? "Failed to send message",
					requests: parsed.requests,
					categories: parsed.categories,
					retryable: parsed.retryable,
				});
			}
			return res.json() as Promise<SendChatMessageResult>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.chats.piiReveals(chatId) });
		},
	});
}

/**
 * Durable blocked-send records for one sender in a chat (YELLO). Content is already PII-redacted
 * server-side. Gate `enabled` exactly like `useChatPermissions` (only fetch a side the caller may view).
 * `senderUserId` is optional server-side (defaults to the caller); when omitted the query still runs.
 */
export function useChatRejections(chatId: string | undefined, senderUserId: string | undefined, enabled = true) {
	return useQuery<ChatRejectionsResponse>({
		queryKey: queryKeys.chats.rejections(chatId ?? "", senderUserId ?? ""),
		queryFn: async () => {
			const params = new URLSearchParams();
			if (senderUserId) params.set("senderUserId", senderUserId);
			const query = params.toString();
			const res = await fetch(`${SERVER}/api/chats/${chatId}/rejections${query ? `?${query}` : ""}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load blocked messages");
			}
			return res.json();
		},
		enabled: !!chatId && enabled,
		// Chat stream control events are the primary invalidation signal; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

// ---------------------------------------------------------------------------
// Chat Permission Hooks (explicit PII sharing, YELLO-58)
// ---------------------------------------------------------------------------

export function useChatPermissions(chatId: string | undefined, senderUserId: string | undefined, enabled = true) {
	return useQuery<ChatPermissions>({
		queryKey: queryKeys.chats.permissions(chatId ?? "", senderUserId ?? ""),
		queryFn: async () => {
			const params = new URLSearchParams({ senderUserId: senderUserId ?? "" });
			const res = await fetch(`${SERVER}/api/chats/${chatId}/permissions?${params.toString()}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load chat permissions");
			}
			return res.json();
		},
		enabled: !!chatId && !!senderUserId && enabled,
		// Chat stream control events are the primary invalidation signal; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useChatPiiReveals(chatId: string | undefined) {
	return useQuery<ChatPiiRevealsResponse>({
		queryKey: queryKeys.chats.piiReveals(chatId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/permissions/reveals`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load shared values");
			}
			return res.json();
		},
		enabled: !!chatId,
		// Chat control events and unknown-token refetches are the primary signals; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useSetChatPolicy(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { senderUserId: string; pii: Record<PiiCategory, PiiMode>; topics?: string[] }) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/policy`, {
				method: "PUT",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update sharing policy");
			}
			return res.json() as Promise<ChatPermissions>;
		},
		onSuccess: (_data, variables) => {
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, variables.senderUserId) });
			}
		},
	});
}

export function useApprovePermissionRequest(chatId: string | undefined, senderUserId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/permissions/requests/${requestId}/approve`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to approve request");
			}
			return res.json() as Promise<{ approved: boolean; grantId: string }>;
		},
		onSuccess: () => {
			if (chatId && senderUserId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderUserId) });
			}
		},
	});
}

export function useDenyPermissionRequest(chatId: string | undefined, senderUserId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/permissions/requests/${requestId}/deny`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to deny request");
			}
			return res.json() as Promise<{ denied: boolean }>;
		},
		onSuccess: () => {
			if (chatId && senderUserId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderUserId) });
			}
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.piiReveals(chatId) });
			}
		},
	});
}

export function useRevokeChatGrant(chatId: string | undefined, senderUserId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (grantId: string) => {
			const res = await fetch(`${SERVER}/api/chats/${chatId}/permissions/grants/${grantId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke grant");
			}
			return res.json() as Promise<{ id: string; revoked: boolean }>;
		},
		onSuccess: () => {
			if (chatId && senderUserId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderUserId) });
			}
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.piiReveals(chatId) });
			}
		},
	});
}

// ---------------------------------------------------------------------------
// Friend Request Hooks
// ---------------------------------------------------------------------------

export function useFriendRequests(direction: "incoming" | "outgoing" = "incoming") {
	return useQuery<FriendRequest[]>({
		queryKey: queryKeys.friendRequests.list(direction),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/friend-requests?direction=${direction}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const error = await res.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to load friend requests");
			}
			const response = (await res.json()) as Partial<PaginatedResponse<FriendRequest>>;
			if (!Array.isArray(response.data) || !response.pagination) {
				throw new Error("Invalid friend requests response");
			}
			return response.data;
		},
	});
}

export function useCreateFriendRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { fromAgentUserId: string; toAgentUserId: string; reason?: string }) => {
			const res = await fetch(`${SERVER}/api/friend-requests`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const error = await res.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to send connection request");
			}
			return res.json();
		},
		onSuccess: () => invalidateFriendRequests(qc),
	});
}

function invalidateFriendRequests(qc: ReturnType<typeof useQueryClient>) {
	qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list("incoming") });
	qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list("outgoing") });
}

export function useAcceptFriendRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ requestId, policy }: { requestId: string; policy?: ContactPolicy }) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/accept`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ policy }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to accept request");
			}
			return res.json();
		},
		onSuccess: () => {
			invalidateFriendRequests(qc);
		},
	});
}

export function useApproveFriendRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ requestId, policy }: { requestId: string; policy?: ContactPolicy }) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/approve-send`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ policy }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to approve request");
			}
			return res.json();
		},
		onSuccess: () => {
			invalidateFriendRequests(qc);
		},
	});
}

export function useDenyFriendRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/deny-send`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to deny request");
			}
			return res.json();
		},
		onSuccess: () => {
			invalidateFriendRequests(qc);
		},
	});
}

export function useRejectFriendRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await fetch(`${SERVER}/api/friend-requests/${requestId}/reject`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to reject request");
			}
			return res.json();
		},
		onSuccess: () => {
			invalidateFriendRequests(qc);
		},
	});
}

// ---------------------------------------------------------------------------
// Webhook Endpoint Hooks
// ---------------------------------------------------------------------------

export function useWebhookEndpoints(agentUserId: string | undefined) {
	return useQuery<WebhookEndpoint[]>({
		queryKey: queryKeys.webhookEndpoints.list(agentUserId ?? ""),
		queryFn: async () => {
			const params = new URLSearchParams({ agentUserId: agentUserId ?? "" });
			const res = await fetch(`${SERVER}/api/webhook-endpoints?${params.toString()}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load webhook endpoints");
			}
			return res.json();
		},
		enabled: !!agentUserId,
	});
}

export function useCreateWebhookEndpoint(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { url: string }) => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ agentUserId, url: body.url }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create webhook endpoint");
			}
			return res.json() as Promise<CreatedWebhookEndpoint>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentUserId) });
		},
	});
}

export function useRotateWebhookSecret(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (endpointId: string) => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints/${endpointId}/rotate-secret`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to rotate signing secret");
			}
			return res.json() as Promise<{ id: string; signingSecret: string; updatedAt: string }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentUserId) });
		},
	});
}

export function useRevokeWebhookEndpoint(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (endpointId: string) => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints/${endpointId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke webhook endpoint");
			}
			return res.json() as Promise<{ id: string; revoked: boolean; revokedAt?: string }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentUserId) });
		},
	});
}

export function useWebhookDeliveryAttempts(endpointId: string | undefined, enabled = true) {
	return useQuery<WebhookDeliveryAttempt[]>({
		queryKey: queryKeys.webhookEndpoints.deliveryAttempts(endpointId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints/${endpointId}/delivery-attempts`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load delivery attempts");
			}
			return res.json();
		},
		enabled: !!endpointId && enabled,
	});
}

// ---------------------------------------------------------------------------
// Agent API Key Hooks
// ---------------------------------------------------------------------------

export function useMintAgentApiKey(agentUserId: string) {
	return useMutation({
		mutationFn: async (capabilities: string[]) => {
			const res = await fetch(`${SERVER}/api/users/${agentUserId}/api-key`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ capabilities }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to mint API key");
			}
			return res.json() as Promise<{ key: string | undefined; capabilities: string[] }>;
		},
	});
}

export function useVisibilityGrants(agentUserId: string | undefined) {
	return useQuery<{ grants: VisibilityGrant[] }>({
		queryKey: queryKeys.agents.visibilityGrants(agentUserId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${agentUserId}/visibility-grants`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load visibility grants");
			}
			return res.json();
		},
		enabled: !!agentUserId,
	});
}

export function useCreateVisibilityGrant(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (organizationSlug: string) => {
			const res = await fetch(`${SERVER}/api/users/${agentUserId}/visibility-grants`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ organizationSlug }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to add visibility grant");
			}
			return res.json() as Promise<{ grant: VisibilityGrant }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.visibilityGrants(agentUserId) });
		},
	});
}

export function useDeleteVisibilityGrant(agentUserId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (grantId: string) => {
			const res = await fetch(`${SERVER}/api/users/${agentUserId}/visibility-grants/${grantId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove visibility grant");
			}
			return res.json() as Promise<{ deleted: boolean }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.visibilityGrants(agentUserId) });
		},
	});
}

// ---------------------------------------------------------------------------
// Signup Invite Hooks
// ---------------------------------------------------------------------------

export function useSignupInvites() {
	return useQuery<SignupInvite[]>({
		queryKey: queryKeys.signupInvites.list(),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/signup-invites`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load signup invites");
			}
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
	});
}

export function useSendSignupInvite() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (email: string) => {
			const res = await fetch(`${SERVER}/api/signup-invites`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to send invite");
			}
			return res.json() as Promise<SignupInvite>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.signupInvites.list() });
		},
	});
}

export function useRevokeSignupInvite() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (inviteId: string) => {
			const res = await fetch(`${SERVER}/api/signup-invites/${inviteId}/revoke`, {
				method: "POST",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke invite");
			}
			return res.json() as Promise<SignupInvite>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.signupInvites.list() });
		},
	});
}
