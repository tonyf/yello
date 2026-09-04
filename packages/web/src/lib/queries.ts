import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	AgentLifecycle,
	Chat,
	ChatPermissionRequest,
	ChatPolicyModes,
	ChatShareGrant,
	OrganizationTeam,
	PiiCategory,
	PiiMode,
	Scope,
} from "@/components/agents/types";
import { ApiError, api, parseApiResponse } from "@/lib/api-client";
import type {
	AgentProfileResponse,
	ConnectionPolicy,
	ConnectionRequest,
	CreateConnectionRequest,
	OwnerScopeAgent,
	SwarmDetail,
	SwarmEndResponse,
	SwarmListResponse,
	UserProfileResponse,
} from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";

export type OwnerProfile = UserProfileResponse;
export type PublicAgentProfile = AgentProfileResponse;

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

// ---------------------------------------------------------------------------
// Query Keys
// ---------------------------------------------------------------------------

export const queryKeys = {
	agents: {
		list: () => ["agents", "list"] as const,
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
		all: () => ["profiles"] as const,
		detail: (handle: string) => ["profiles", "detail", handle] as const,
		agent: (handle: string, username: string) => ["profiles", "agent", handle, username] as const,
	},
	chats: {
		list: () => ["chats", "list"] as const,
		detail: (chatId: string, viewerId?: string) =>
			["chats", "detail", chatId, ...(viewerId ? (["viewer", viewerId] as const) : [])] as const,
		policies: () => ["chats", "policy"] as const,
		policy: (chatId: string, senderAgentId: string) =>
			[...queryKeys.chats.policies(), chatId, senderAgentId] as const,
		permissionRequests: (chatId: string) => ["chats", "permissionRequests", chatId] as const,
		grants: (chatId: string) => ["chats", "grants", chatId] as const,
	},
	connections: {
		lists: () => ["connections", "list"] as const,
		list: (viewerId: string, query: string, pageSize = 24, activeOrganizationId?: string | null) =>
			["connections", "list", { viewerId, query, pageSize, activeOrganizationId }] as const,
		eligibilities: () => ["connections", "eligibility"] as const,
		eligibility: (viewerId: string, sourceAgentId: string, peerUserIds: readonly string[]) =>
			["connections", "eligibility", { viewerId, sourceAgentId, peerUserIds }] as const,
		preference: (viewerId: string, peerUserId: string) =>
			["connections", "preference", { viewerId, peerUserId }] as const,
	},
	connectionRequests: {
		list: (direction: string, viewerId?: string, scope: "active" | "all" = "all") =>
			["connectionRequests", "list", { direction, viewerId: viewerId ?? null, scope }] as const,
		lookup: (viewerId: string, username: string) => ["connectionRequests", "lookup", { viewerId, username }] as const,
	},
	presence: {
		snapshots: (agentIds: readonly string[]) => ["presence", "snapshots", agentIds.join(",")] as const,
	},
	swarms: {
		list: (status: string, viewerId?: string) => ["swarms", "list", status, viewerId ?? "anonymous"] as const,
		detail: (swarmId: string, viewerId?: string) => ["swarms", "detail", swarmId, viewerId ?? "anonymous"] as const,
	},
};

// ---------------------------------------------------------------------------
// Query Hooks
// ---------------------------------------------------------------------------

export function useOwnedAgents(viewerId: string | undefined, { enabled = true }: { enabled?: boolean } = {}) {
	return useQuery<OwnerScopeAgent[]>({
		queryKey: [...queryKeys.agents.list(), "viewer", viewerId ?? "signed-out"],
		queryFn: async () => (await parseApiResponse(api.agents.$get())).agents,
		enabled: enabled && !!viewerId,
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

export function usePendingAgentAuth(agentId: string | undefined, userCode: string | undefined) {
	return useQuery({
		queryKey: [...queryKeys.agents.pendingRuntime(agentId ?? ""), userCode ?? ""],
		queryFn: async () => {
			if (!agentId || !userCode) throw new Error("Agent id and user code are required");
			return parseApiResponse(
				api.agents[":agentId"]["pending-approval"].$get({
					param: { agentId },
					query: { code: userCode },
				}),
			);
		},
		enabled: !!agentId && !!userCode,
		retry: false,
	});
}

export class AgentApprovalError extends Error {
	constructor(
		message: string,
		public readonly code?: string,
	) {
		super(message);
		this.name = "AgentApprovalError";
	}
}

function agentApprovalError(error: unknown, fallback: string) {
	if (!(error instanceof ApiError) || !error.details || typeof error.details !== "object") {
		return new AgentApprovalError(fallback);
	}
	const { error: errorCode, code } = error.details as { error?: unknown; code?: unknown };
	return new AgentApprovalError(
		error.message || fallback,
		typeof errorCode === "string" ? errorCode : typeof code === "string" ? code : undefined,
	);
}

/** Atomically approve Agent Auth and create the Yello ephemeral profile. */
export function useActivateAgentAuthRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { agentId: string; userCode: string; isPublic: boolean }) => {
			try {
				return await parseApiResponse(api.agents.ephemeral.$post({ json: body }));
			} catch (error) {
				throw agentApprovalError(error, "Failed to connect the agent");
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
		},
	});
}

/** Approve a device registration and bind its runtime to an existing persistent profile. */
export function useBindPersistentAgentAuthRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { profile: string; agentId: string; userCode: string }) => {
			const [owner, username, ...rest] = body.profile.split("/");
			if (!owner || !username || rest.length > 0) {
				throw new AgentApprovalError("Approval link does not identify an owner-qualified persistent profile.");
			}
			try {
				return await parseApiResponse(
					api.agents[":agentId"].bind.$post({
						param: { agentId: username },
						json: { deviceCode: body.agentId, userCode: body.userCode, owner },
					}),
				);
			} catch (error) {
				throw agentApprovalError(error, "Failed to bind the agent runtime");
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
		},
	});
}

/** Denial goes through the code-verifying human endpoint; no Yello profile is created. */
export function useDenyAgentAuthRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: { agentId: string; userCode: string }) => {
			return parseApiResponse(api.agents.ephemeral.deny.$post({ json: body }));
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
		queryFn: () => parseApiResponse(api.profiles[":handle"].$get({ param: { handle: handle ?? "" } })),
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
		queryFn: () =>
			parseApiResponse(
				api.profiles[":handle"][":username"].$get({
					param: { handle: handle ?? "", username: username ?? "" },
				}),
			),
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

export function useCreatePersistentAgent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: {
			name: string;
			username: string;
			description?: string;
			visibility: "private" | "organization" | "public";
		}) => {
			return (await parseApiResponse(api.agents.$post({ json: input }))) as AgentLifecycle;
		},
		onSuccess: () => invalidateOwnedAgentInventories(qc),
	});
}

// ---------------------------------------------------------------------------
// Chat Hooks
// ---------------------------------------------------------------------------

export function useChats(
	targetAgentId?: string,
	{
		enabled = true,
		peerUserId,
		viewerId,
		swarmId,
	}: { enabled?: boolean; peerUserId?: string; viewerId?: string; swarmId?: string } = {},
) {
	return useQuery<Chat[]>({
		queryKey: [
			...queryKeys.chats.list(),
			...(targetAgentId ? [targetAgentId] : []),
			...(peerUserId ? ["peer", peerUserId] : []),
			...(viewerId ? ["viewer", viewerId] : []),
			...(swarmId ? ["swarm", swarmId] : []),
		],
		queryFn: async () => {
			const chats: Chat[] = [];
			for (let page = 1; ; page += 1) {
				const response = await parseApiResponse(
					api.chats.$get({
						query: {
							pageSize: "100",
							page: String(page),
							...(peerUserId ? { peerUserId } : {}),
							...(swarmId ? { swarmId } : {}),
						},
					}),
				);
				chats.push(...response.data);
				if (!response.pagination.hasMore) return chats;
			}
		},
		enabled,
	});
}

// ---------------------------------------------------------------------------
// Swarm Hooks
// ---------------------------------------------------------------------------

export function useSwarms(status: "active" | "ended" | "all", viewerId: string | undefined, enabled = true) {
	return useQuery<SwarmListResponse["swarms"]>({
		queryKey: queryKeys.swarms.list(status, viewerId),
		queryFn: async () => (await parseApiResponse(api.swarms.$get({ query: { status } }))).swarms,
		enabled: enabled && !!viewerId,
	});
}

export function useSwarm(swarmId: string | undefined, viewerId: string | undefined, enabled = true) {
	const pageSize = 50;
	return useInfiniteQuery<SwarmDetail>({
		queryKey: queryKeys.swarms.detail(swarmId ?? "", viewerId),
		queryFn: async ({ pageParam, signal }) =>
			parseApiResponse(
				api.swarms[":swarmId"].$get(
					{
						param: { swarmId: swarmId ?? "" },
						query: { page: String(pageParam), pageSize: String(pageSize) },
					},
					{ init: { signal } },
				),
			),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		enabled: enabled && !!swarmId && !!viewerId,
	});
}

function invalidateSwarms(qc: ReturnType<typeof useQueryClient>, swarmId?: string) {
	void qc.invalidateQueries({ queryKey: ["swarms", "list"] });
	if (swarmId) void qc.invalidateQueries({ queryKey: ["swarms", "detail", swarmId] });
	invalidateOwnedAgentInventories(qc);
}

export function useEndSwarm() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (swarmId: string) =>
			(await parseApiResponse(api.swarms[":swarmId"].end.$post({ param: { swarmId } }))) as SwarmEndResponse,
		onSuccess: (_data, swarmId) => invalidateSwarms(qc, swarmId),
	});
}

export function useUpdateSwarm() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: { swarmId: string; visibility: "private" | "organization" | "public" }) =>
			parseApiResponse(
				api.swarms[":swarmId"].$patch({
					param: { swarmId: input.swarmId },
					json: { visibility: input.visibility },
				}),
			),
		onSuccess: (_data, input) => invalidateSwarms(qc, input.swarmId),
	});
}

export function useRemoveSwarmMember() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: { swarmId: string; agentProfileId: string }) =>
			parseApiResponse(
				api.swarms[":swarmId"].members[":agentProfileId"].$delete({
					param: { swarmId: input.swarmId, agentProfileId: input.agentProfileId },
				}),
			),
		onSuccess: (_data, input) => invalidateSwarms(qc, input.swarmId),
	});
}

export function useDeleteChat() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (chatId: string) => {
			return (await parseApiResponse(api.chats[":chatId"].$delete({ param: { chatId } }))) as Chat;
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
		queryFn: () =>
			parseApiResponse(
				api.chats[":chatId"].policies[":agentId"].$get({
					param: { chatId: chatId ?? "", agentId: senderAgentId ?? "" },
				}),
			),
		enabled: !!chatId && !!senderAgentId && enabled,
		// Chat stream control events are the primary invalidation signal; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useChatPermissionRequests(chatId: string | undefined, enabled = true) {
	return useQuery<ChatPermissionRequest[]>({
		queryKey: queryKeys.chats.permissionRequests(chatId ?? ""),
		queryFn: async () => {
			const response = await parseApiResponse(
				api.chats[":chatId"]["permission-requests"].$get({ param: { chatId: chatId ?? "" } }),
			);
			return response.data as ChatPermissionRequest[];
		},
		enabled: !!chatId && enabled,
		refetchInterval: 60_000,
	});
}

export function useChatGrants(chatId: string | undefined) {
	return useQuery<ChatShareGrant[]>({
		queryKey: queryKeys.chats.grants(chatId ?? ""),
		queryFn: async () => {
			const response = await parseApiResponse(api.chats[":chatId"].grants.$get({ param: { chatId: chatId ?? "" } }));
			return response.data as ChatShareGrant[];
		},
		enabled: !!chatId,
		// Chat control events and unknown-token refetches are the primary signals; this poll is only a missed-event safety net.
		refetchInterval: 60_000,
	});
}

export function useSetChatPolicy(chatId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (body: { senderAgentId: string; pii: Record<PiiCategory, PiiMode>; topics?: string[] }) =>
			parseApiResponse(
				api.chats[":chatId"].policies[":agentId"].$put({
					param: { chatId: chatId ?? "", agentId: body.senderAgentId },
					json: { pii: body.pii, topics: body.topics },
				}),
			),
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
		mutationFn: (requestId: string) =>
			parseApiResponse(
				api.chats[":chatId"]["permission-requests"][":id"].$patch({
					param: { chatId: chatId ?? "", id: requestId },
					json: { status },
				}),
			),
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
		mutationFn: (grantId: string) =>
			parseApiResponse(
				api.chats[":chatId"].grants[":id"].$delete({
					param: { chatId: chatId ?? "", id: grantId },
				}),
			),
		onSuccess: () => {
			if (!chatId) return;
			qc.invalidateQueries({ queryKey: queryKeys.chats.grants(chatId) });
		},
	});
}

// ---------------------------------------------------------------------------
// Connection Request Hooks
// ---------------------------------------------------------------------------

export function useConnectionRequests(
	direction: "incoming" | "outgoing" = "incoming",
	viewerId?: string,
	scope: "active" | "all" = "all",
) {
	return useQuery<ConnectionRequest[]>({
		queryKey: queryKeys.connectionRequests.list(direction, viewerId, scope),
		queryFn: async () => {
			const requests: ConnectionRequest[] = [];
			for (let page = 1; ; page += 1) {
				const response = await parseApiResponse(
					api.connections.requests.$get({
						query: { direction, scope, page: String(page), pageSize: "100" },
					}),
				);
				requests.push(...response.data);
				if (!response.pagination.hasMore) return requests;
			}
		},
		enabled: !!viewerId,
	});
}

export function invalidateRelationshipQueries(qc: ReturnType<typeof useQueryClient>) {
	void qc.invalidateQueries({ queryKey: ["connectionRequests", "list"] });
	// Eligibility is a sender-specific projection of each loaded list page. Whenever
	// relationship membership changes, both caches must be refreshed as one unit.
	void qc.invalidateQueries({ queryKey: queryKeys.connections.lists() });
	void qc.invalidateQueries({ queryKey: queryKeys.connections.eligibilities() });
	void qc.invalidateQueries({ queryKey: ["profiles"] });
	void qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
	void qc.invalidateQueries({ queryKey: ["chats", "detail"] });
}

export function useCreateConnectionRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (body: CreateConnectionRequest) => parseApiResponse(api.connections.requests.$post({ json: body })),
		onSuccess: () => invalidateRelationshipQueries(qc),
	});
}

export function useAcceptConnectionRequest({
	onConnectionsRefreshed,
}: {
	onConnectionsRefreshed?: () => void | Promise<void>;
} = {}) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ requestId, policy }: { requestId: string; policy?: ConnectionPolicy }) =>
			parseApiResponse(
				api.connections.requests[":id"].$patch({
					param: { id: requestId },
					json: { action: "accept", policy },
				}),
			),
		onSuccess: async () => {
			// Keep the accepted request visible until its replacement connection is
			// available and its sender eligibility is refreshed, then let the page
			// select that person before removing the request.
			await qc.invalidateQueries({ queryKey: queryKeys.connections.lists() });
			await qc.invalidateQueries({ queryKey: queryKeys.connections.eligibilities() });
			await onConnectionsRefreshed?.();
			void qc.invalidateQueries({ queryKey: ["connectionRequests", "list"] });
			void qc.invalidateQueries({ queryKey: ["profiles"] });
			void qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
			void qc.invalidateQueries({ queryKey: ["chats", "detail"] });
		},
	});
}

export function useApproveConnectionRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ requestId, policy }: { requestId: string; policy?: ConnectionPolicy }) =>
			parseApiResponse(
				api.connections.requests[":id"].$patch({
					param: { id: requestId },
					json: { action: "approve_send", policy },
				}),
			),
		onSuccess: () => invalidateRelationshipQueries(qc),
	});
}

export function useDenyConnectionRequestSend() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (requestId: string) =>
			parseApiResponse(
				api.connections.requests[":id"].$patch({
					param: { id: requestId },
					json: { action: "deny_send" },
				}),
			),
		onSuccess: () => invalidateRelationshipQueries(qc),
	});
}

export function useRejectConnectionRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (requestId: string) =>
			parseApiResponse(
				api.connections.requests[":id"].$patch({
					param: { id: requestId },
					json: { action: "reject" },
				}),
			),
		onSuccess: () => invalidateRelationshipQueries(qc),
	});
}

export function useWithdrawConnectionRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (requestId: string) =>
			parseApiResponse(api.connections.requests[":id"].$delete({ param: { id: requestId } })),
		onSuccess: () => invalidateRelationshipQueries(qc),
	});
}
