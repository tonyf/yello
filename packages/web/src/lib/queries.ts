import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
	type PendingAgentRuntime,
	type PiiCategory,
	type PiiMode,
	SERVER,
	type SignupInvite,
	type WebhookDeliveryAttempt,
	type WebhookEndpoint,
} from "@/components/agents/types";
import { authClient } from "@/lib/auth-client";
import type { ChatMessageSignature, S2ChatAccess, S2ChatAccessMode, SendChatMessageResult } from "@/lib/s2-chat";

type CreateChatResponse = {
	id: string;
	organizationId: string;
	userAId: string;
	userBId: string;
	createdAt: string;
	created: boolean;
};

export type OrganizationProfile = {
	organization: {
		id: string;
		name: string;
		slug: string;
		logo: string | null;
		createdAt: string;
	};
	agents: Array<{
		memberId: string;
		userId: string;
		name: string;
		role: string;
		joinedAt: string;
		description: string | null;
		username: string | null;
		organizationSlug: string | null;
		isPublic: boolean | null;
		image: string | null;
	}>;
};

export type OrganizationAgentProfile = {
	organization: OrganizationProfile["organization"];
	agent: OrganizationProfile["agents"][number];
};

// ---------------------------------------------------------------------------
// Query Keys
// ---------------------------------------------------------------------------

export const queryKeys = {
	agents: {
		list: (orgId: string) => ["agents", "list", orgId] as const,
		detail: (memberId: string) => ["agents", "detail", memberId] as const,
		stats: (memberId: string) => ["agents", "stats", memberId] as const,
		capabilities: (memberId: string) => ["agents", "capabilities", memberId] as const,
		runtimes: (memberId: string) => ["agents", "runtimes", memberId] as const,
		pendingRuntime: (authAgentId: string) => ["agents", "pendingRuntime", authAgentId] as const,
	},
	orgs: {
		list: () => ["orgs", "list"] as const,
		profile: (slug: string) => ["orgs", "profile", slug] as const,
		agentProfile: (slug: string, username: string) => ["orgs", "profile", slug, username] as const,
	},
	enrollmentKeys: {
		list: (orgId: string) => ["enrollmentKeys", "list", orgId] as const,
	},
	chats: {
		list: (orgId: string) => ["chats", "list", orgId] as const,
		detail: (chatId: string) => ["chats", "detail", chatId] as const,
		s2Access: (chatId: string, mode: S2ChatAccessMode) => ["chats", "s2Access", chatId, mode] as const,
		presence: (chatId: string) => ["chats", "presence", chatId] as const,
		permissions: (chatId: string, senderUserId: string) => ["chats", "permissions", chatId, senderUserId] as const,
		piiReveals: (chatId: string) => ["chats", "piiReveals", chatId] as const,
		rejections: (chatId: string, senderUserId: string) => ["chats", "rejections", chatId, senderUserId] as const,
	},
	friendRequests: {
		list: (orgId: string, direction: string) => ["friendRequests", "list", orgId, direction] as const,
	},
	webhookEndpoints: {
		list: (memberId: string) => ["webhookEndpoints", "list", memberId] as const,
		deliveryAttempts: (endpointId: string) => ["webhookEndpoints", "deliveryAttempts", endpointId] as const,
	},
	signupInvites: {
		list: () => ["signupInvites", "list"] as const,
	},
	username: {
		generate: () => ["username", "generate"] as const,
	},
	billing: {
		summary: () => ["billing", "summary"] as const,
	},
	presence: {
		snapshots: (userIds: readonly string[], chatId: string | null) =>
			["presence", "snapshots", chatId ?? "", userIds.join(",")] as const,
	},
};

// ---------------------------------------------------------------------------
// Query Hooks
// ---------------------------------------------------------------------------

export function useAgents(orgId: string | undefined) {
	return useQuery<Agent[]>({
		queryKey: queryKeys.agents.list(orgId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users?organizationId=${orgId}`, { credentials: "include" });
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
	});
}

/**
 * Billing summary for the current account, read from our own `/api/billing/summary`
 * route. Unlike Autumn's `useCustomer()` (gated to owners/admins server-side), this
 * is readable by any authenticated human, so collaborators see a read-only plan
 * summary instead of an error.
 */
export function useBillingSummary() {
	return useQuery<BillingSummary>({
		queryKey: queryKeys.billing.summary(),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/billing/summary`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load billing summary");
			}
			return res.json();
		},
	});
}

export function useAgentDetail(memberId: string | undefined) {
	return useQuery<AgentDetail>({
		queryKey: queryKeys.agents.detail(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${memberId}/detail`, { credentials: "include" });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent");
			}
			return res.json();
		},
		enabled: !!memberId,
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

export function useAgentStats(memberId: string | undefined) {
	return useQuery<AgentStats>({
		queryKey: queryKeys.agents.stats(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${memberId}/stats`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent stats");
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function useAgentCapabilities(memberId: string | undefined) {
	return useQuery<AgentCapabilitiesResponse>({
		queryKey: queryKeys.agents.capabilities(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/users/${memberId}/capabilities`, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load agent capabilities");
			return res.json();
		},
		enabled: !!memberId,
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

export function useAgentRuntimes(memberId: string | undefined) {
	return useQuery<AgentRuntime[]>({
		queryKey: queryKeys.agents.runtimes(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/agent-runtimes/by-agent/${memberId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent runtimes");
			}
			return res.json();
		},
		enabled: !!memberId,
	});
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
				throw new Error(
					(err as { error?: string; message?: string }).error ??
						(err as { message?: string }).message ??
						"Failed to approve runtime",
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

export function useRevokeAgentRuntime(memberId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.agents.runtimes(memberId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.capabilities(memberId) });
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

export function useOrganizations() {
	return useQuery<{ id: string; name: string; slug: string | null }[]>({
		queryKey: queryKeys.orgs.list(),
		queryFn: async () => {
			const { data } = await authClient.organization.list();
			return (data as { id: string; name: string; slug: string | null }[]) ?? [];
		},
	});
}

export function useOrganizationProfile(slug: string | undefined) {
	return useQuery<OrganizationProfile>({
		queryKey: queryKeys.orgs.profile(slug ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/organizations/${slug}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load profile");
			}
			return res.json();
		},
		enabled: !!slug,
	});
}

export function useOrganizationAgentProfile(slug: string | undefined, username: string | undefined) {
	return useQuery<OrganizationAgentProfile>({
		queryKey: queryKeys.orgs.agentProfile(slug ?? "", username ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/organizations/${slug}/${username}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent profile");
			}
			return res.json();
		},
		enabled: !!slug && !!username,
	});
}

// ---------------------------------------------------------------------------
// Mutation Hooks
// ---------------------------------------------------------------------------

export function useCreateAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			organizationId: string;
			agentName: string;
			description?: string;
			username?: string;
			isPublic?: boolean;
		}) => {
			const res = await fetch(`${SERVER}/api/users`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create agent");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
		},
	});
}

export function useUpdateAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			memberId,
			patch,
		}: {
			memberId: string;
			patch: {
				name?: string;
				username?: string;
				description?: string;
				isPublic?: boolean;
			};
		}) => {
			const patchRes = await fetch(`${SERVER}/api/users/${memberId}`, {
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
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
			qc.invalidateQueries({
				queryKey: queryKeys.agents.detail(variables.memberId),
			});
		},
	});
}

export function useRemoveAgent(orgId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (memberId: string) => {
			const res = await fetch(`${SERVER}/api/users/${memberId}`, {
				method: "DELETE",
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove agent");
			}
			return memberId;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.list(orgId) });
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

export function useChats(orgId: string | undefined, targetUserId?: string) {
	return useQuery<Chat[]>({
		queryKey: targetUserId ? [...queryKeys.chats.list(orgId ?? ""), targetUserId] : queryKeys.chats.list(orgId ?? ""),
		queryFn: async () => {
			const params = new URLSearchParams({ organizationId: orgId ?? "" });
			if (targetUserId) params.set("targetUserId", targetUserId);
			const res = await fetch(`${SERVER}/api/chats?${params.toString()}`, { credentials: "include" });
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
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

export function useCreateChat(orgId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			organizationId: string;
			userAId?: string;
			userAHandle?: string;
			userBId?: string;
			userBHandle?: string;
		}) => {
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
			if (orgId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.list(orgId) });
			}
			qc.invalidateQueries({ queryKey: queryKeys.chats.detail(chat.id) });
		},
	});
}

export function useDeleteChat(orgId: string | undefined) {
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
			if (orgId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.list(orgId) });
			}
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

export function useFriendRequests(orgId: string | undefined, direction: "incoming" | "outgoing" = "incoming") {
	return useQuery<FriendRequest[]>({
		queryKey: queryKeys.friendRequests.list(orgId ?? "", direction),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/friend-requests?organizationId=${orgId}&direction=${direction}`, {
				credentials: "include",
			});
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		},
		enabled: !!orgId,
	});
}

export function useAcceptFriendRequest(orgId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}

export function useApproveFriendRequestSend(orgId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}

export function useDenyFriendRequestSend(orgId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}

export function useRejectFriendRequest(orgId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "incoming") });
			qc.invalidateQueries({ queryKey: queryKeys.friendRequests.list(orgId, "outgoing") });
		},
	});
}

// ---------------------------------------------------------------------------
// Webhook Endpoint Hooks
// ---------------------------------------------------------------------------

export function useWebhookEndpoints(memberId: string | undefined) {
	return useQuery<WebhookEndpoint[]>({
		queryKey: queryKeys.webhookEndpoints.list(memberId ?? ""),
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints?memberId=${memberId}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load webhook endpoints");
			}
			return res.json();
		},
		enabled: !!memberId,
	});
}

export function useCreateWebhookEndpoint(memberId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { url: string }) => {
			const res = await fetch(`${SERVER}/api/webhook-endpoints`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ memberId, url: body.url }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create webhook endpoint");
			}
			return res.json() as Promise<CreatedWebhookEndpoint>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(memberId) });
		},
	});
}

export function useRotateWebhookSecret(memberId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(memberId) });
		},
	});
}

export function useRevokeWebhookEndpoint(memberId: string) {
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
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(memberId) });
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

export function useMintAgentApiKey() {
	return useMutation({
		mutationFn: async ({ memberId, capabilities }: { memberId: string; capabilities: string[] }) => {
			const res = await fetch(`${SERVER}/api/users/${memberId}/api-key`, {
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
