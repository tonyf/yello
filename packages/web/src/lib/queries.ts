import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateContactRequest, PaginatedResponse } from "@yellobook/core/contracts";
import type {
	Agent,
	AgentCapabilitiesResponse,
	AgentDetail,
	Chat,
	ChatPermissionRequest,
	ChatPolicyModes,
	ChatShareGrant,
	ContactPolicy,
	ContactRequest,
	OrganizationTeam,
	PiiCategory,
	PiiMode,
	Scope,
} from "@/components/agents/types";
import { api, browserApi } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

async function fetchAllPages<T>(
	fetchPage: (page: number) => Promise<{ ok: boolean; json(): Promise<unknown> }>,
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
	profile: {
		name: string;
		username: string;
		image: string | null;
	};
	agents: Array<{
		agentId: string;
		name: string;
		description: string | null;
		username: string;
		isPublic: boolean;
		image: string | null;
	}>;
};

export type PublicAgentProfile = {
	agent: OwnerProfile["agents"][number];
	owner: {
		handle: string;
		name: string;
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

function ownerHandle(owner: Agent["owner"] | PublicAgentProfile["owner"] | undefined | null) {
	if (!owner) return null;
	if (typeof owner.handle === "string" && owner.handle) return owner.handle;
	return "username" in owner ? (owner.username ?? null) : null;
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
		apiKeys: (agentId: string) => ["agents", "apiKeys", agentId] as const,
		detail: (agentId: string, viewerId?: string) =>
			viewerId
				? (["agents", "detail", agentId, "viewer", viewerId] as const)
				: (["agents", "detail", agentId] as const),
		capabilities: (agentId: string, viewerId?: string) =>
			viewerId
				? (["agents", "capabilities", agentId, "viewer", viewerId] as const)
				: (["agents", "capabilities", agentId] as const),
		pendingRuntime: (authAgentId: string) => ["agents", "pendingRuntime", authAgentId] as const,
	},
	scopes: {
		me: (viewerId?: string) =>
			viewerId ? (["scopes", "me", "viewer", viewerId] as const) : (["scopes", "me"] as const),
	},
	organizations: {
		list: () => ["organization", "list"] as const,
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
		policy: (chatId: string, senderAgentId: string) => ["chats", "policy", chatId, senderAgentId] as const,
		permissionRequests: (chatId: string) => ["chats", "permissionRequests", chatId] as const,
		grants: (chatId: string) => ["chats", "grants", chatId] as const,
	},
	contactRequests: {
		list: (direction: string, agentId?: string, viewerId?: string) =>
			["contactRequests", "list", { agentId: agentId ?? null, direction, viewerId: viewerId ?? null }] as const,
	},
	presence: {
		snapshots: (agentIds: readonly string[]) => ["presence", "snapshots", agentIds.join(",")] as const,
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
			// Composed client-side from the RESTful auth surface (organization
			// list/members/teams); there is no monolithic scopes endpoint.
			const organizations = await authClient.organization.list();
			if (organizations.error) {
				throw new Error(organizations.error.message ?? "Failed to load organizations");
			}
			const organizationScopes = await Promise.all(
				(organizations.data ?? []).map(async (organization): Promise<Scope> => {
					const [members, teams] = await Promise.all([
						authClient.organization.listMembers({ query: { organizationId: organization.id } }),
						authClient.organization.listTeams({ query: { organizationId: organization.id } }),
					]);
					const memberRows = members.data?.members ?? [];
					const role = memberRows.find((member) => member.userId === viewerId)?.role ?? "member";
					const roles = role.split(",").map((value) => value.trim());
					return {
						type: "organization",
						id: organization.id,
						slug: organization.slug ?? organization.id,
						name: organization.name,
						logo: organization.logo ?? null,
						role,
						canManage: roles.includes("owner") || roles.includes("admin"),
						teams: (teams.data ?? []).map((team) => ({ id: team.id, name: team.name })),
					};
				}),
			);
			return { scopes: [{ type: "personal" }, ...organizationScopes] };
		},
		enabled: !!viewerId,
	});
}

/** Bare organization rows for the sidebar switcher — no members/teams fan-out. */
export function useOrganizations(enabled = true) {
	return useQuery({
		queryKey: queryKeys.organizations.list(),
		queryFn: async () => {
			const { data, error } = await authClient.organization.list();
			if (error) throw new Error(error.message ?? "Failed to load organizations");
			return data ?? [];
		},
		enabled,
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

/** Pending device-approval details straight from the agent-auth plugin. */
type PendingAgentAuthRequest = {
	name: string;
	status: string;
	mode: string;
	agent_capability_grants: Array<{ capability?: string; status?: string }>;
};

export function usePendingAgentAuth(agentId: string | undefined, userCode: string | undefined) {
	return useQuery<PendingAgentAuthRequest>({
		queryKey: [...queryKeys.agents.pendingRuntime(agentId ?? ""), userCode ?? ""],
		queryFn: async () => {
			if (!agentId || !userCode) throw new Error("Agent id and device code are required");
			const response = await api.agents[":id"]["pending-approval"].$get({
				param: { id: agentId },
				query: { code: userCode },
			});
			if (!response.ok) {
				const error = await response.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Runtime request not found or expired");
			}
			return (await response.json()) as PendingAgentAuthRequest;
		},
		enabled: !!agentId && !!userCode,
	});
}

/** Approve or deny a device-authorization request through the agent-auth plugin. */
export function useResolveAgentAuthRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: {
			agentId: string;
			userCode: string;
			action: "approve" | "deny";
			capabilities?: string[];
		}) => {
			const result = await authClient.$fetch<{ status: string }>("/agent/approve-capability", {
				method: "POST",
				body: {
					agent_id: body.agentId,
					user_code: body.userCode,
					action: body.action,
					...(body.capabilities?.length ? { capabilities: body.capabilities } : {}),
				},
			});
			if (result.error) {
				throw new Error(result.error.message ?? `Failed to ${body.action} the runtime request`);
			}
			return result.data;
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
		},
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
				description?: string | null;
				isPublic?: boolean;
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
			qc.invalidateQueries({ queryKey: ["profiles"] });
			qc.invalidateQueries({ queryKey: ["discovery", "directory"] });
			qc.invalidateQueries({ queryKey: ["discovery", "contacts"] });
			qc.invalidateQueries({ queryKey: ["contactRequests", "list"] });
		},
	});
}

function avatarUploadFile(blob: Blob) {
	return new File([blob], "avatar.png", { type: "image/png" });
}

export function useUploadUserAvatar() {
	return useMutation({
		mutationFn: async (blob: Blob) => {
			const response = await api.users.me.avatar.$put({ form: { image: avatarUploadFile(blob) } });
			if (!response.ok) {
				const error = await response.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to update profile image");
			}
			return response.json();
		},
		onSuccess: () => authClient.$store.notify("$sessionSignal"),
	});
}

export function useRemoveUserAvatar() {
	return useMutation({
		mutationFn: async () => {
			const response = await api.users.me.avatar.$delete();
			if (!response.ok) {
				const error = await response.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to remove profile image");
			}
		},
		onSuccess: () => authClient.$store.notify("$sessionSignal"),
	});
}

export function useUploadAgentAvatar() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ agentId, blob }: { agentId: string; blob: Blob }) => {
			const response = await api.agents[":id"].avatar.$put({
				param: { id: agentId },
				form: { image: avatarUploadFile(blob) },
			});
			if (!response.ok) {
				const error = await response.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to update profile image");
			}
			return response.json();
		},
		onSuccess: (_data, variables) => {
			invalidateOwnedAgentInventories(qc);
			void qc.invalidateQueries({ queryKey: queryKeys.agents.detail(variables.agentId) });
			void qc.invalidateQueries({ queryKey: ["profiles"] });
		},
	});
}

export function useRemoveAgentAvatar() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (agentId: string) => {
			const response = await api.agents[":id"].avatar.$delete({ param: { id: agentId } });
			if (!response.ok) {
				const error = await response.json().catch(() => ({}));
				throw new Error((error as { error?: string }).error ?? "Failed to remove profile image");
			}
		},
		onSuccess: (_data, agentId) => {
			invalidateOwnedAgentInventories(qc);
			void qc.invalidateQueries({ queryKey: queryKeys.agents.detail(agentId) });
			void qc.invalidateQueries({ queryKey: ["profiles"] });
		},
	});
}

export function useCreatePersistentAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: { name: string; username?: string; description?: string; isPublic: boolean }) => {
			const res = await api.agents.$post({ json: input });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to create agent");
			}
			return (await res.json()) as Agent;
		},
		onSuccess: () => invalidateOwnedAgentInventories(qc),
	});
}

export type AgentApiKey = {
	id: string;
	name: string | null;
	start: string | null;
	enabled: boolean;
	expiresAt: string | null;
	createdAt: string;
	lastRequest: string | null;
};

export function useAgentApiKeys(agentId: string | undefined) {
	return useQuery<AgentApiKey[]>({
		queryKey: queryKeys.agents.apiKeys(agentId ?? ""),
		queryFn: async () => {
			const res = await api.agents[":id"]["api-keys"].$get({ param: { id: agentId ?? "" } });
			if (!res.ok) throw new Error("Failed to load API keys");
			return ((await res.json()) as { data: AgentApiKey[] }).data;
		},
		enabled: !!agentId,
	});
}

export function useCreateAgentApiKey(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (name?: string) => {
			const res = await api.agents[":id"]["api-keys"].$post({
				param: { id: agentId },
				json: name ? { name } : {},
			});
			if (!res.ok) throw new Error("Failed to create API key");
			return (await res.json()) as AgentApiKey & { key: string };
		},
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agents.apiKeys(agentId) }),
	});
}

export function useRevokeAgentApiKey(agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (keyId: string) => {
			const res = await api.agents[":id"]["api-keys"][":keyId"].$delete({
				param: { id: agentId, keyId },
			});
			if (!res.ok) throw new Error("Failed to revoke API key");
		},
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agents.apiKeys(agentId) }),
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

// ---------------------------------------------------------------------------
// Chat Permission Hooks (explicit PII sharing, YELLO-58)
// ---------------------------------------------------------------------------

export function useChatPolicy(chatId: string | undefined, senderAgentId: string | undefined, enabled = true) {
	return useQuery<ChatPolicyModes>({
		queryKey: queryKeys.chats.policy(chatId ?? "", senderAgentId ?? ""),
		queryFn: async () => {
			const res = await api.chats[":chatId"].policies[":agentId"].$get({
				param: { chatId: chatId ?? "", agentId: senderAgentId ?? "" },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load chat policy");
			}
			// TODO(YELLO-130): reconcile with InferResponseType; the wire contract narrows category fields.
			return (await res.json()) as unknown as ChatPolicyModes;
		},
		enabled: !!chatId && !!senderAgentId && enabled,
		// Chat stream control events are the primary invalidation signal; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useChatPermissionRequests(chatId: string | undefined, enabled = true) {
	return useQuery<ChatPermissionRequest[]>({
		queryKey: queryKeys.chats.permissionRequests(chatId ?? ""),
		queryFn: async () => {
			const res = await api.chats[":chatId"]["permission-requests"].$get({ param: { chatId: chatId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load sharing requests");
			}
			// TODO(YELLO-130): reconcile with InferResponseType; the wire contract narrows category fields.
			const body = (await res.json()) as unknown as { data: ChatPermissionRequest[] };
			return body.data;
		},
		enabled: !!chatId && enabled,
		refetchInterval: 60_000,
	});
}

export function useChatGrants(chatId: string | undefined) {
	return useQuery<ChatShareGrant[]>({
		queryKey: queryKeys.chats.grants(chatId ?? ""),
		queryFn: async () => {
			const res = await api.chats[":chatId"].grants.$get({ param: { chatId: chatId ?? "" } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load shared values");
			}
			// TODO(YELLO-130): reconcile with InferResponseType; the wire contract narrows category fields.
			const body = (await res.json()) as unknown as { data: ChatShareGrant[] };
			return body.data;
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
			const res = await api.chats[":chatId"].policies[":agentId"].$put({
				param: { chatId: chatId ?? "", agentId: body.senderAgentId },
				json: { pii: body.pii, topics: body.topics },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to update sharing policy");
			}
			return (await res.json()) as unknown as ChatPolicyModes;
		},
		onSuccess: (_data, variables) => {
			if (chatId) {
				qc.invalidateQueries({ queryKey: queryKeys.chats.policy(chatId, variables.senderAgentId) });
			}
		},
	});
}

function useDecidePermissionRequest(chatId: string | undefined, status: "approved" | "denied") {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (requestId: string) => {
			const res = await api.chats[":chatId"]["permission-requests"][":id"].$patch({
				param: { chatId: chatId ?? "", id: requestId },
				json: { status },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? `Failed to ${status.replace(/d$/, "")} request`);
			}
			return (await res.json()) as unknown as ChatPermissionRequest & { grantId: string | null };
		},
		onSuccess: () => {
			if (!chatId) return;
			qc.invalidateQueries({ queryKey: queryKeys.chats.permissionRequests(chatId) });
			qc.invalidateQueries({ queryKey: queryKeys.chats.grants(chatId) });
		},
	});
}

export function useApprovePermissionRequest(chatId: string | undefined) {
	return useDecidePermissionRequest(chatId, "approved");
}

export function useDenyPermissionRequest(chatId: string | undefined) {
	return useDecidePermissionRequest(chatId, "denied");
}

export function useRevokeChatGrant(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (grantId: string) => {
			const res = await api.chats[":chatId"].grants[":id"].$delete({
				param: { chatId: chatId ?? "", id: grantId },
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to revoke grant");
			}
			return (await res.json()) as unknown as ChatShareGrant;
		},
		onSuccess: () => {
			if (!chatId) return;
			qc.invalidateQueries({ queryKey: queryKeys.chats.grants(chatId) });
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
				if (!response.pagination.hasMore) return requests;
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
