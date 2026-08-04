import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateContactRequest, PaginatedResponse } from "@yellobook/core/contracts";
import type { ChatStreamEvent } from "@yellobook/core/s2-chat";
import { useEffect, useState } from "react";
import type {
	Agent,
	AgentCapabilitiesResponse,
	AgentDetail,
	AgentRuntime,
	BillingSummary,
	Chat,
	ChatPermissions,
	ChatPiiRevealsResponse,
	ContactPolicy,
	ContactRequest,
	CreatedWebhookEndpoint,
	OrganizationTeam,
	PendingAgentRuntime,
	PiiCategory,
	PiiMode,
	Scope,
	SignupInvite,
	VisibilityGrant,
	WebhookDeliveryAttempt,
	WebhookEndpoint,
} from "@/components/agents/types";
import { api, browserApi } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

type SignupInvitesClient = {
	$get: () => Promise<Response>;
	$post: (input: { json: { email: string } }) => Promise<Response>;
	":id": { revoke: { $post: (input: { param: { id: string } }) => Promise<Response> } };
};

// The server route is exported through a broad Hono type, so it is not present in ApiType yet.
const signupInvitesApi = (api as unknown as { "signup-invites": SignupInvitesClient })["signup-invites"];

async function fetchAllPages<T>(
	fetchPage: (page: number) => Promise<Response>,
	httpError: string,
	invalidResponse: string,
): Promise<T[]> {
	const data: T[] = [];
	for (let page = 1; ; page += 1) {
		const res = await fetchPage(page);
		if (!res.ok) {
			const error = await res.json().catch(() => ({}));
			throw new Error((error as { error?: string }).error ?? httpError);
		}
		const response = (await res.json()) as Partial<PaginatedResponse<T>>;
		if (
			!Array.isArray(response.data) ||
			!response.pagination ||
			!Number.isInteger(response.pagination.totalPages) ||
			(response.pagination.totalPages ?? -1) < 0
		) {
			throw new Error(invalidResponse);
		}
		data.push(...response.data);
		if (page >= response.pagination.totalPages) return data;
	}
}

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
		agentId: string;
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
		detail: (agentId: string, viewerId?: string) =>
			viewerId
				? (["agents", "detail", agentId, "viewer", viewerId] as const)
				: (["agents", "detail", agentId] as const),
		capabilities: (agentId: string, viewerId?: string) =>
			viewerId
				? (["agents", "capabilities", agentId, "viewer", viewerId] as const)
				: (["agents", "capabilities", agentId] as const),
		runtimes: (agentId: string, viewerId?: string) =>
			viewerId
				? (["agents", "runtimes", agentId, "viewer", viewerId] as const)
				: (["agents", "runtimes", agentId] as const),
		pendingRuntime: (authAgentId: string) => ["agents", "pendingRuntime", authAgentId] as const,
		visibilityGrants: (agentId: string) => ["agents", "visibilityGrants", agentId] as const,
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
	chats: {
		list: () => ["chats", "list"] as const,
		detail: (chatId: string, viewerId?: string) =>
			["chats", "detail", chatId, ...(viewerId ? (["viewer", viewerId] as const) : [])] as const,
		s2Access: (chatId: string, viewerId?: string) =>
			["chats", "s2Access", chatId, ...(viewerId ? (["viewer", viewerId] as const) : [])] as const,
		permissions: (chatId: string, senderAgentId: string) => ["chats", "permissions", chatId, senderAgentId] as const,
		piiReveals: (chatId: string) => ["chats", "piiReveals", chatId] as const,
	},
	contactRequests: {
		list: (direction: string, agentId?: string, viewerId?: string) =>
			["contactRequests", "list", { agentId: agentId ?? null, direction, viewerId: viewerId ?? null }] as const,
	},
	webhookEndpoints: {
		list: (agentId: string) => ["webhookEndpoints", "list", agentId] as const,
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
			const agents = await fetchAllPages<Agent>(
				(page) => api.agents.$get({ query: { pageSize: "100", page: String(page) } }),
				"Failed to load agents",
				"Invalid agents response",
			);
			return agents.map((agent) => normalizeAgent(agent));
		},
		enabled,
	});
}

export function useMeScopes(viewerId: string | undefined) {
	return useQuery<{ scopes: Scope[] }>({
		queryKey: queryKeys.scopes.me(viewerId),
		queryFn: async () => {
			const res = await api.users.me.scopes.$get();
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
			const res = await api.billing.summary.$get({ query: { scope } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load billing summary");
			}
			return (await res.json()) as BillingSummary;
		},
	});
}

export function useAgentDetail(agentId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentDetail>({
		queryKey: queryKeys.agents.detail(agentId ?? "", viewerId),
		queryFn: async () => {
			const res = await api.agents[":id"].detail.$get({ param: { id: agentId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent");
			}
			return (await res.json()) as AgentDetail;
		},
		enabled: !!agentId && !!viewerId,
	});
}

export function useAgentCapabilities(agentId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentCapabilitiesResponse>({
		queryKey: queryKeys.agents.capabilities(agentId ?? "", viewerId),
		queryFn: async () => {
			const res = await api.agents[":id"].capabilities.$get({ param: { id: agentId ?? "" } });
			if (!res.ok) throw new Error("Failed to load agent capabilities");
			return (await res.json()) as AgentCapabilitiesResponse;
		},
		enabled: !!agentId && !!viewerId,
	});
}

export function usePendingAgentRuntime(authAgentId: string | undefined) {
	return useQuery<PendingAgentRuntime | null>({
		queryKey: queryKeys.agents.pendingRuntime(authAgentId ?? ""),
		queryFn: async () => {
			if (!authAgentId) throw new Error("authAgentId is required");
			const res = await api["agent-runtimes"].$get({ query: { status: "pending", authAgentId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load runtime request");
			}
			const payload = (await res.json()) as unknown as { data?: PendingAgentRuntime[] };
			const runtime = payload.data?.[0];
			// An empty list for a specific authAgentId means the approval link is stale or
			// expired — surface it as an error instead of rendering an empty approval page.
			if (!runtime) throw new Error("Runtime request not found or expired");
			return runtime;
		},
		enabled: !!authAgentId,
	});
}

export function useAgentRuntimes(agentId: string | undefined, viewerId: string | undefined) {
	return useQuery<AgentRuntime[]>({
		queryKey: queryKeys.agents.runtimes(agentId ?? "", viewerId),
		queryFn: async () => {
			if (!agentId) throw new Error("agentId is required");
			const res = await api["agent-runtimes"].$get({ query: { agentId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load agent runtimes");
			}
			const payload = (await res.json()) as { data?: AgentRuntime[] };
			return payload.data ?? [];
		},
		enabled: !!agentId && !!viewerId,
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
		mutationFn: async (body: { authAgentId: string; userCode: string; agentId: string; capabilities: string[] }) => {
			const res = await api["agent-runtimes"].approve.$post({ json: body });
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
		mutationFn: async (body: { authAgentId: string; userCode: string; agentId?: string; reason?: string }) => {
			const res = await api["agent-runtimes"].deny.$post({ json: body });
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

export function useRevokeAgentRuntime(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (runtimeLinkId: string) => {
			const res = await api["agent-runtimes"][":runtimeLinkId"].$delete({ param: { runtimeLinkId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke runtime");
			}
			return res.json();
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.runtimes(agentId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.capabilities(agentId) });
		},
	});
}

export function useGeneratedUsername(enabled: boolean) {
	return useQuery<string>({
		queryKey: queryKeys.username.generate(),
		queryFn: async () => {
			const res = await api.agents["generate-username"].$get();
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
			const res = await api.profiles[":handle"].$get({ param: { handle: handle ?? "" } });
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
			const res = await api.profiles[":handle"][":username"].$get({
				param: { handle: handle ?? "", username: username ?? "" },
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
			internalDescription?: string;
			username?: string;
			isPublic?: boolean;
			owner: CreateAgentOwner;
		}) => {
			const res = await api.agents.$post({ json: body });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new ApiRequestError((err as { error?: string }).error ?? "Failed to create agent", res.status);
			}
			return res.json();
		},
		onSuccess: () => {
			invalidateOwnedAgentInventories(qc);
		},
	});
}

function invalidateOwnedAgentInventories(qc: ReturnType<typeof useQueryClient>) {
	void qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
	void qc.invalidateQueries({ queryKey: ["discovery", "owner-agents"] });
}

export function useUpdateAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			agentId,
			patch,
		}: {
			agentId: string;
			patch: {
				name?: string;
				username?: string;
				description?: string;
				internalDescription?: string;
				isPublic?: boolean;
				teamId?: string | null;
			};
		}) => {
			const patchRes = await api.agents[":id"].$patch({ param: { id: agentId }, json: patch });
			if (!patchRes.ok) {
				const err = await patchRes.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update");
			}
		},
		onSuccess: (_data, variables) => {
			invalidateOwnedAgentInventories(qc);
			qc.invalidateQueries({
				queryKey: queryKeys.agents.detail(variables.agentId),
			});
		},
	});
}

export function useRemoveAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (agentId: string) => {
			const res = await api.agents[":id"].$delete({ param: { id: agentId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove agent");
			}
			return agentId;
		},
		onSuccess: () => {
			invalidateOwnedAgentInventories(qc);
		},
	});
}

// ---------------------------------------------------------------------------
// Chat Hooks
// ---------------------------------------------------------------------------

export function useChats(
	targetAgentId?: string,
	{ enabled = true, viewerId }: { enabled?: boolean; viewerId?: string } = {},
) {
	return useQuery<Chat[]>({
		queryKey: [
			...queryKeys.chats.list(),
			...(targetAgentId ? [targetAgentId] : []),
			...(viewerId ? ["viewer", viewerId] : []),
		],
		queryFn: () => browserApi.listChats(),
		enabled,
	});
}

export function useChatDetail(chatId: string | undefined, viewerId: string | null) {
	return useQuery<Chat>({
		queryKey: queryKeys.chats.detail(chatId ?? "", viewerId ?? "signed-out"),
		queryFn: async () => {
			const res = await api.chats[":chatId"].$get({ param: { chatId: chatId ?? "" } });
			if (!res.ok) throw new Error("Failed to load chat");
			return res.json() as Promise<Chat>;
		},
		enabled: !!chatId && !!viewerId,
	});
}

export function useDeleteChat() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (chatId: string) => {
			const res = await api.chats[":chatId"].$delete({ param: { chatId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to delete chat");
			}
			return res.json() as unknown as Promise<Chat>;
		},
		onSuccess: (_data, chatId) => {
			qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
			qc.removeQueries({ queryKey: queryKeys.chats.detail(chatId) });
		},
	});
}

export function useChatMessages(chatId: string | undefined, enabled = true) {
	const [events, setEvents] = useState<ChatStreamEvent[]>([]);
	const [error, setError] = useState<Error | null>(null);
	const [isLoading, setIsLoading] = useState(false);

	useEffect(() => {
		setEvents([]);
		setError(null);
		if (!chatId || !enabled) return;
		const abortController = new AbortController();
		let nextSeqNum = 0;
		setIsLoading(true);

		void (async () => {
			while (!abortController.signal.aborted) {
				try {
					for await (const event of browserApi.readChatMessages(chatId, {
						startIdx: nextSeqNum,
						signal: abortController.signal,
					})) {
						nextSeqNum = Math.max(nextSeqNum, event.seqNum + 1);
						setEvents((current) =>
							current.some((candidate) => candidate.seqNum === event.seqNum) ? current : [...current, event],
						);
						setIsLoading(false);
					}
					if (!abortController.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
				} catch (cause) {
					if (abortController.signal.aborted) return;
					setError(cause instanceof Error ? cause : new Error("Failed to read chat messages"));
					setIsLoading(false);
					return;
				}
			}
		})();

		return () => abortController.abort();
	}, [chatId, enabled]);

	return { events, error, isLoading };
}

// ---------------------------------------------------------------------------
// Chat Permission Hooks (explicit PII sharing, YELLO-58)
// ---------------------------------------------------------------------------

export function useChatPermissions(chatId: string | undefined, senderAgentId: string | undefined, enabled = true) {
	return useQuery<ChatPermissions>({
		queryKey: queryKeys.chats.permissions(chatId ?? "", senderAgentId ?? ""),
		queryFn: async () => {
			const res = await api.chats[":chatId"].permissions.$get({
				param: { chatId: chatId ?? "" },
				query: { senderAgentId: senderAgentId ?? "" },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load chat permissions");
			}
			// TODO(YELLO-130): reconcile with InferResponseType; the legacy permission contract narrows category fields.
			return (await res.json()) as unknown as ChatPermissions;
		},
		enabled: !!chatId && !!senderAgentId && enabled,
		// Chat stream control events are the primary invalidation signal; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useChatPiiReveals(chatId: string | undefined) {
	return useQuery<ChatPiiRevealsResponse>({
		queryKey: queryKeys.chats.piiReveals(chatId ?? ""),
		queryFn: async () => {
			const res = await api.chats[":chatId"].permissions.reveals.$get({ param: { chatId: chatId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load shared values");
			}
			// TODO(YELLO-130): reconcile with InferResponseType; the legacy reveal contract narrows category fields.
			return (await res.json()) as unknown as ChatPiiRevealsResponse;
		},
		enabled: !!chatId,
		// Chat control events and unknown-token refetches are the primary signals; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useSetChatPolicy(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { senderAgentId: string; pii: Record<PiiCategory, PiiMode>; topics?: string[] }) => {
			const res = await api.chats[":chatId"].policy.$put({ param: { chatId: chatId ?? "" }, json: body });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update sharing policy");
			}
			return res.json() as Promise<ChatPermissions>;
		},
		onSuccess: (_data, variables) => {
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, variables.senderAgentId) });
			}
		},
	});
}

export function useApprovePermissionRequest(chatId: string | undefined, senderAgentId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await api["permission-requests"][":id"].$patch({
				param: { id: requestId },
				json: { status: "approved" },
			} as never);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to approve request");
			}
			return res.json() as Promise<{ approved: boolean; grantId: string }>;
		},
		onSuccess: () => {
			if (chatId && senderAgentId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderAgentId) });
			}
		},
	});
}

export function useDenyPermissionRequest(chatId: string | undefined, senderAgentId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await api["permission-requests"][":id"].$patch({
				param: { id: requestId },
				json: { status: "denied" },
			} as never);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to deny request");
			}
			return res.json() as Promise<{ denied: boolean }>;
		},
		onSuccess: () => {
			if (chatId && senderAgentId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderAgentId) });
			}
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.piiReveals(chatId) });
			}
		},
	});
}

export function useRevokeChatGrant(chatId: string | undefined, senderAgentId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (grantId: string) => {
			const res = await api.chats[":chatId"].permissions.grants[":id"].$delete({
				param: { chatId: chatId ?? "", id: grantId },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke grant");
			}
			return res.json() as Promise<{ id: string; revoked: boolean }>;
		},
		onSuccess: () => {
			if (chatId && senderAgentId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.permissions(chatId, senderAgentId) });
			}
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.piiReveals(chatId) });
			}
		},
	});
}

// ---------------------------------------------------------------------------
// Contact Request Hooks
// ---------------------------------------------------------------------------

export function useContactRequests(
	direction: "incoming" | "outgoing" = "incoming",
	agentId?: string,
	viewerId?: string,
) {
	return useQuery<ContactRequest[]>({
		queryKey: queryKeys.contactRequests.list(direction, agentId, viewerId),
		queryFn: async () => {
			const requests: ContactRequest[] = [];
			for (let page = 1; ; page += 1) {
				const response = await browserApi.listContactRequestPage({ direction, agentId, page, pageSize: 100 });
				requests.push(...response.data);
				if (page >= response.pagination.totalPages) return requests;
			}
		},
		enabled: !!viewerId,
	});
}

export function useCreateContactRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (body: CreateContactRequest) => browserApi.createContactRequest(body),
		onSuccess: () => invalidateContactRequests(qc),
	});
}

function invalidateContactRequests(qc: ReturnType<typeof useQueryClient>) {
	void qc.invalidateQueries({ queryKey: ["contactRequests", "list"] });
	void qc.invalidateQueries({ queryKey: ["discovery", "directory"] });
	void qc.invalidateQueries({ queryKey: ["discovery", "contacts"] });
	void qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
	void qc.invalidateQueries({ queryKey: ["chats", "detail"] });
}

export function useAcceptContactRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ requestId, policy }: { requestId: string; policy?: ContactPolicy }) =>
			browserApi.acceptContactRequest(requestId, { policy }),
		onSuccess: () => {
			invalidateContactRequests(qc);
		},
	});
}

export function useApproveContactRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ requestId, policy }: { requestId: string; policy?: ContactPolicy }) =>
			browserApi.approveContactRequestSend(requestId, { policy }),
		onSuccess: () => {
			invalidateContactRequests(qc);
		},
	});
}

export function useDenyContactRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (requestId: string) => browserApi.denyContactRequestSend(requestId),
		onSuccess: () => {
			invalidateContactRequests(qc);
		},
	});
}

export function useRejectContactRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (requestId: string) => browserApi.rejectContactRequest(requestId),
		onSuccess: () => {
			invalidateContactRequests(qc);
		},
	});
}

// ---------------------------------------------------------------------------
// Webhook Endpoint Hooks
// ---------------------------------------------------------------------------

export function useWebhookEndpoints(agentId: string | undefined) {
	return useQuery<WebhookEndpoint[]>({
		queryKey: queryKeys.webhookEndpoints.list(agentId ?? ""),
		queryFn: async () => {
			const res = await api["webhook-endpoints"].$get({ query: { agentId: agentId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load webhook endpoints");
			}
			return res.json();
		},
		enabled: !!agentId,
	});
}

export function useCreateWebhookEndpoint(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { url: string }) => {
			const res = await api["webhook-endpoints"].$post({ json: { agentId, url: body.url } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create webhook endpoint");
			}
			return res.json() as Promise<CreatedWebhookEndpoint>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentId) });
		},
	});
}

export function useRotateWebhookSecret(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (endpointId: string) => {
			const res = await api["webhook-endpoints"][":endpointId"]["rotate-secret"].$post({ param: { endpointId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to rotate signing secret");
			}
			return res.json() as Promise<{ id: string; signingSecret: string; updatedAt: string }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentId) });
		},
	});
}

export function useRevokeWebhookEndpoint(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (endpointId: string) => {
			const res = await api["webhook-endpoints"][":endpointId"].$delete({ param: { endpointId } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke webhook endpoint");
			}
			return res.json() as Promise<{ id: string; revoked: boolean; revokedAt?: string }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.webhookEndpoints.list(agentId) });
		},
	});
}

export function useWebhookDeliveryAttempts(endpointId: string | undefined, enabled = true) {
	return useQuery<WebhookDeliveryAttempt[]>({
		queryKey: queryKeys.webhookEndpoints.deliveryAttempts(endpointId ?? ""),
		queryFn: async () => {
			const res = await api["webhook-endpoints"][":endpointId"]["delivery-attempts"].$get({
				param: { endpointId: endpointId ?? "" },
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

export function useVisibilityGrants(agentId: string | undefined) {
	return useQuery<{ grants: VisibilityGrant[] }>({
		queryKey: queryKeys.agents.visibilityGrants(agentId ?? ""),
		queryFn: async () => {
			const res = await api.agents[":id"]["visibility-grants"].$get({ param: { id: agentId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load visibility grants");
			}
			return res.json();
		},
		enabled: !!agentId,
	});
}

export function useCreateVisibilityGrant(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (organizationSlug: string) => {
			const res = await api.agents[":id"]["visibility-grants"].$post({
				param: { id: agentId },
				json: { organizationSlug },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to add visibility grant");
			}
			return res.json() as Promise<{ grant: VisibilityGrant }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.visibilityGrants(agentId) });
		},
	});
}

export function useDeleteVisibilityGrant(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (grantId: string) => {
			const res = await api.agents[":id"]["visibility-grants"][":grantId"].$delete({
				param: { id: agentId, grantId },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to remove visibility grant");
			}
			return res.json() as Promise<{ deleted: boolean }>;
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.visibilityGrants(agentId) });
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
			const res = await signupInvitesApi.$get();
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
			const res = await signupInvitesApi.$post({ json: { email } });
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
			const res = await signupInvitesApi[":id"].revoke.$post({ param: { id: inviteId } });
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
