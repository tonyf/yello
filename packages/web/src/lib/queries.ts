import { type InfiniteData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type {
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
	BillingStatusResponse,
	ConnectionPolicy,
	ConnectionRequest,
	CreateConnectionRequest,
	OrganizationCreationAccess,
	OwnedAgentsResponse,
	OwnerScopeAgent,
	UpdateAgentRequest,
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
	billing: {
		all: () => ["billing"] as const,
		organizationCreation: (viewerId?: string) =>
			["billing", "organization-creation", viewerId ?? "signed-out"] as const,
		status: (viewerId?: string, organizationId?: string | null) =>
			["billing", "status", viewerId ?? "signed-out", organizationId ?? "personal"] as const,
	},
	apiKeys: {
		list: (viewerId?: string) => ["api-keys", "list", viewerId ?? "signed-out"] as const,
	},
	agents: {
		list: () => ["agents", "list"] as const,
		detail: (agentId: string) => ["agents", "detail", agentId] as const,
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
		list: (
			viewerId: string,
			query: string,
			pageSize = 24,
			activeOrganizationId?: string | null,
			scope: "all" | "direct" = "all",
		) => ["connections", "list", { viewerId, query, pageSize, activeOrganizationId, scope }] as const,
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
};

// ---------------------------------------------------------------------------
// Query Hooks
// ---------------------------------------------------------------------------

export function useOrganizationCreationAccess(viewerId: string | undefined, enabled = true) {
	return useQuery<OrganizationCreationAccess>({
		queryKey: queryKeys.billing.organizationCreation(viewerId),
		queryFn: () => parseApiResponse(api.billing["organization-creation"].$get()),
		enabled: enabled && !!viewerId,
	});
}

export function useBillingStatus(viewerId: string | undefined, organizationId: string | null = null) {
	return useQuery<BillingStatusResponse>({
		queryKey: queryKeys.billing.status(viewerId, organizationId),
		queryFn: async () => {
			const status = await parseApiResponse(api.billing.status.$get());

			if (status.customerId !== (organizationId ?? viewerId)) {
				throw new Error("Billing scope changed. Refresh to check this scope’s usage.");
			}

			return status;
		},
		enabled: !!viewerId,
	});
}

/** The owner inventory in server pages, newest first; `data` is every loaded page's agents. */
export function useOwnedAgents(
	viewerId: string | undefined,
	{ enabled = true, search = "", kind }: { enabled?: boolean; search?: string; kind?: OwnerScopeAgent["kind"] } = {},
) {
	return useInfiniteQuery({
		queryKey: [...queryKeys.agents.list(), "viewer", viewerId ?? "signed-out", { search, kind }],
		queryFn: ({ pageParam, signal }) =>
			parseApiResponse(
				api.agents.$get(
					{ query: { cursor: pageParam, pageSize: "50", search: search || undefined, kind } },
					{ init: { signal } },
				),
			),
		// SAFETY: The first page has no cursor; later pages pass the server's opaque cursor back.
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (page) => page.pagination.nextCursor ?? undefined,
		select: (data) => data.pages.flatMap((page) => page.agents),
		// A new search keeps the same viewer's previous results on screen until its first page arrives.
		placeholderData: (previous, query) => (query?.queryKey[3] === (viewerId ?? "signed-out") ? previous : undefined),
		enabled: enabled && !!viewerId,
	});
}

export function useOwnedAgent(viewerId: string | undefined, agentId: string) {
	return useQuery({
		queryKey: [...queryKeys.agents.detail(agentId), "viewer", viewerId ?? "signed-out"],
		queryFn: ({ signal }) =>
			parseApiResponse(api.agents[":agentId"].$get({ param: { agentId } }, { init: { signal } })),
		enabled: !!viewerId,
		// A malformed or unknown id cannot succeed on retry.
		retry: (failureCount, error) =>
			!(error instanceof ApiError && (error.status === 400 || error.status === 404)) && failureCount < 3,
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

			return data;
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

function agentApprovalError(cause: unknown, fallback: string) {
	if (!(cause instanceof ApiError)) return new AgentApprovalError(fallback);

	const details = z.object({ error: z.string().optional() }).safeParse(cause.details).data;

	return new AgentApprovalError(cause.message || fallback, details?.error ?? cause.code);
}

/** Atomically approve Agent Auth and create the Yello ephemeral profile. */
export function useActivateAgentAuthRequest() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (body: { agentId: string; userCode: string; username: string; isPublic: boolean }) => {
			try {
				return await parseApiResponse(api.agents.ephemeral.$post({ json: body }));
			} catch (error) {
				throw agentApprovalError(error, "Failed to connect the agent");
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
			qc.invalidateQueries({ queryKey: ["agents", "detail"] });
		},
	});
}

/** Approve a device registration and bind its runtime to an existing persistent profile. */
export function useBindPersistentAgentAuthRequest() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (body: { profile: string; agentId: string; userCode: string }) => {
			try {
				return await parseApiResponse(
					api.agents[":agentId"].bind.$post({
						param: { agentId: body.profile },
						json: { deviceCode: body.agentId, userCode: body.userCode },
					}),
				);
			} catch (error) {
				throw agentApprovalError(error, "Failed to bind the agent runtime");
			}
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
			qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
			qc.invalidateQueries({ queryKey: ["agents", "detail"] });
		},
	});
}

/** Approve additional capabilities through the existing Agent Auth device flow. */
export function useApproveAgentCapabilities() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (body: { agentId: string; userCode: string; capabilities: string[] }) => {
			const { data, error } = await authClient.agent.approveCapability({
				agent_id: body.agentId,
				user_code: body.userCode,
				action: "approve",
				capabilities: body.capabilities,
			});

			if (error) {
				const details = z.object({ error: z.string().optional() }).safeParse(error).data;

				throw new AgentApprovalError(
					error.message ?? "Failed to approve capabilities",
					details?.error ?? error.code,
				);
			}

			return data;
		},
		onSuccess: (_data, variables) => {
			qc.invalidateQueries({ queryKey: queryKeys.agents.pendingRuntime(variables.agentId) });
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
	void qc.invalidateQueries({ queryKey: queryKeys.billing.all() });
	void qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
	void qc.invalidateQueries({ queryKey: ["agents", "detail"] });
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
			return await parseApiResponse(api.agents.$post({ json: input }));
		},
		onSuccess: () => invalidateOwnedAgentInventories(qc),
	});
}

function ownedInventoryKey(viewerId?: string) {
	return viewerId ? [...queryKeys.agents.list(), "viewer", viewerId] : queryKeys.agents.list();
}

async function invalidateAgentSurfaces(qc: ReturnType<typeof useQueryClient>) {
	await Promise.all([
		qc.invalidateQueries({ queryKey: queryKeys.billing.all() }),
		qc.invalidateQueries({ queryKey: queryKeys.agents.list() }),
		qc.invalidateQueries({ queryKey: ["agents", "detail"] }),
		qc.invalidateQueries({ queryKey: queryKeys.profiles.all() }),
		qc.invalidateQueries({ queryKey: queryKeys.connections.lists() }),
		qc.invalidateQueries({ queryKey: queryKeys.connections.eligibilities() }),
		qc.invalidateQueries({ queryKey: ["discovery", "owner-agents"] }),
		qc.invalidateQueries({ queryKey: ["swarms"] }),
		qc.invalidateQueries({ queryKey: ["chats"] }),
	]);
}

export function useUpdateAgent(agentId: string, viewerId?: string) {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (input: UpdateAgentRequest) =>
			parseApiResponse(api.agents[":agentId"].$patch({ param: { agentId }, json: input })),
		onSuccess: async (profile) => {
			const queryKey = ownedInventoryKey(viewerId ?? profile.userId);
			await qc.cancelQueries({ queryKey });
			qc.setQueriesData<InfiniteData<OwnedAgentsResponse>>(
				{ queryKey },
				(data) =>
					data && {
						...data,
						pages: data.pages.map((page) => ({
							...page,
							agents: page.agents.map((agent) =>
								agent.agentId === profile.id
									? {
											...agent,
											name: profile.name,
											username: profile.username,
											description: profile.description,
											image: profile.image,
											kind: profile.kind,
											visibility: profile.visibility,
											organizationId: profile.organizationId,
										}
									: agent,
							),
						})),
					},
			);
			await invalidateAgentSurfaces(qc);
		},
	});
}

export function useDeleteAgent(agentId: string, viewerId?: string) {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: () => parseApiResponse(api.agents[":agentId"].$delete({ param: { agentId } })),
		onSuccess: async ({ agentId: deletedAgentId, deletedChatIds }) => {
			const queryKey = ownedInventoryKey(viewerId);
			await Promise.all([qc.cancelQueries({ queryKey }), qc.cancelQueries({ queryKey: ["chats"] })]);
			qc.setQueriesData<InfiniteData<OwnedAgentsResponse>>(
				{ queryKey },
				(data) =>
					data && {
						...data,
						pages: data.pages.map((page) => ({
							...page,
							agents: page.agents.filter((agent) => agent.agentId !== deletedAgentId),
						})),
					},
			);
			const removedChats = new Set(deletedChatIds);
			qc.setQueriesData<Chat[]>({ queryKey: queryKeys.chats.list() }, (chats) =>
				chats?.filter(
					(chat) =>
						!removedChats.has(chat.id) && chat.agentAId !== deletedAgentId && chat.agentBId !== deletedAgentId,
				),
			);
			qc.removeQueries({
				predicate: (query) =>
					query.queryKey[0] === "chats" &&
					query.queryKey[1] !== "list" &&
					removedChats.has(String(query.queryKey[2])),
			});
			await invalidateAgentSurfaces(qc);
		},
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
		staleTime = 0,
	}: { enabled?: boolean; peerUserId?: string; viewerId?: string; staleTime?: number } = {},
) {
	return useQuery<Chat[]>({
		queryKey: [
			...queryKeys.chats.list(),
			...(targetAgentId ? [targetAgentId] : []),
			...(peerUserId ? ["peer", peerUserId] : []),
			...(viewerId ? ["viewer", viewerId] : []),
		],
		queryFn: async ({ signal }) => {
			const chats: Chat[] = [];

			for (let page = 1; ; page += 1) {
				const response = await parseApiResponse(
					api.chats.$get(
						{
							query: {
								pageSize: "100",
								page: String(page),
								peerUserId: peerUserId || undefined,
							},
						},
						{ init: { signal } },
					),
				);

				chats.push(...response.data);

				if (!response.pagination.hasMore) return chats;
			}
		},
		enabled,
		staleTime,
	});
}

export function useDeleteChat() {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (chatId: string) => {
			return await parseApiResponse(api.chats[":chatId"].$delete({ param: { chatId } }));
		},
		onSuccess: (_data, chatId) => {
			qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
			qc.removeQueries({ queryKey: queryKeys.chats.detail(chatId) });
		},
	});
}

// ---------------------------------------------------------------------------
// API keys (SDK access; the secret is only in the create response)
// ---------------------------------------------------------------------------

export function useApiKeys(viewerId: string | undefined) {
	return useQuery({
		queryKey: queryKeys.apiKeys.list(viewerId),
		queryFn: ({ signal }) => parseApiResponse(api["api-keys"].$get({}, { init: { signal } })),
		enabled: !!viewerId,
	});
}

export function useCreateApiKey(viewerId: string | undefined) {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: (json: Parameters<(typeof api)["api-keys"]["$post"]>[0]["json"]) =>
			parseApiResponse(api["api-keys"].$post({ json })),
		// Show the new key in this viewer's list at once, without its secret, so a slow refresh can't
		// leave it missing. Only the exact list is touched, so another account's cached list never gains it.
		onSuccess: ({ key: _secret, ...created }) => {
			qc.setQueryData<{ keys: Array<typeof created> }>(queryKeys.apiKeys.list(viewerId), (list) =>
				// A list refresh that landed first may already hold the key; replace it rather than add a copy.
				list ? { ...list, keys: [...list.keys.filter(({ id }) => id !== created.id), created] } : list,
			);
		},
		// A failed response can still hide a created key, so refresh the list either way. The refresh is not
		// awaited: returning it would hold the mutation pending, and the one-time secret hidden, until it lands.
		onSettled: () => {
			void qc.invalidateQueries({ queryKey: ["api-keys"] });
		},
	});
}

export function useRevokeApiKey(viewerId: string | undefined) {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (keyId: string) => {
			try {
				await parseApiResponse(api["api-keys"][":keyId"].$delete({ param: { keyId } }));
			} catch (error) {
				// A 404 means the key was already revoked elsewhere; the outcome the user asked for holds.
				if (!(error instanceof ApiError && error.status === 404)) throw error;
			}
		},
		// Drop the key from the list at once and refresh without awaiting, so a slow refetch
		// can't hold the confirmation open after the key is already gone.
		onSuccess: (_data, keyId) => {
			qc.setQueryData<{ keys: Array<{ id: string }> }>(queryKeys.apiKeys.list(viewerId), (list) =>
				list ? { ...list, keys: list.keys.filter(({ id }) => id !== keyId) } : list,
			);
			void qc.invalidateQueries({ queryKey: ["api-keys"] });
		},
	});
}

// ---------------------------------------------------------------------------
// Chat Permission Hooks (explicit PII sharing, YELLO-58)
// ---------------------------------------------------------------------------

export function isChatUnavailableError(cause: unknown) {
	return cause instanceof ApiError && cause.status === 404;
}

export function isPermissionAccessError(cause: unknown) {
	return cause instanceof ApiError && [401, 403, 404].includes(cause.status);
}

function retryChatPermissions(failureCount: number, error: Error) {
	return !isPermissionAccessError(error) && failureCount < 3;
}

export function useChatPolicy(chatId: string | undefined, senderAgentId: string | undefined, enabled = true) {
	return useQuery<ChatPolicyModes>({
		queryKey: queryKeys.chats.policy(chatId ?? "", senderAgentId ?? ""),
		queryFn: ({ signal }) =>
			parseApiResponse(
				api.chats[":chatId"].policies[":agentId"].$get(
					{
						param: { chatId: chatId ?? "", agentId: senderAgentId ?? "" },
					},
					{ init: { signal } },
				),
			),
		enabled: !!chatId && !!senderAgentId && enabled,
		retry: (failureCount, error) => !isChatUnavailableError(error) && failureCount < 3,
		// The permission advisory stream invalidates active-chat queries; polling repairs missed hints.
		refetchInterval: (query) => (isChatUnavailableError(query.state.error) ? false : 60_000),
	});
}

export function useChatPermissionRequests(chatId: string | undefined, enabled = true) {
	return useQuery<ChatPermissionRequest[]>({
		queryKey: queryKeys.chats.permissionRequests(chatId ?? ""),
		queryFn: async ({ signal }) => {
			const response = await parseApiResponse(
				api.chats[":chatId"]["permission-requests"].$get({ param: { chatId: chatId ?? "" } }, { init: { signal } }),
			);

			// SAFETY: Permission request creation validates category against PII_CATEGORIES; the RPC type widens the database text column.
			return response.data as ChatPermissionRequest[];
		},
		enabled: !!chatId && enabled,
		retry: retryChatPermissions,
		refetchInterval: (query) => (isPermissionAccessError(query.state.error) ? false : 60_000),
	});
}

export function useChatGrants(chatId: string | undefined) {
	const qc = useQueryClient();

	return useQuery<ChatShareGrant[]>({
		queryKey: queryKeys.chats.grants(chatId ?? ""),
		queryFn: async ({ signal }) => {
			try {
				const response = await parseApiResponse(
					api.chats[":chatId"].grants.$get({ param: { chatId: chatId ?? "" } }, { init: { signal } }),
				);

				// SAFETY: Grants retain the validated permission request category; the RPC type widens the database text column.
				return response.data as ChatShareGrant[];
			} catch (error) {
				// Unlike a sender-specific policy 404, a grants 404 means the chat itself is
				// inaccessible. Revoking an ephemeral participant can delete it by cascade.
				if (chatId && !signal.aborted && isChatUnavailableError(error)) {
					qc.setQueriesData<Chat[]>({ queryKey: queryKeys.chats.list() }, (chats) =>
						chats?.filter((chat) => chat.id !== chatId),
					);
					qc.removeQueries({ queryKey: queryKeys.chats.detail(chatId) });
					void qc.invalidateQueries({ queryKey: queryKeys.chats.list() });
					void qc.invalidateQueries({ queryKey: queryKeys.agents.list() });
					void qc.invalidateQueries({ queryKey: ["agents", "detail"] });
				}

				throw error;
			}
		},
		enabled: !!chatId,
		retry: retryChatPermissions,
		// Permission hints and unknown-token refetches update active chats; polling repairs missed hints.
		refetchInterval: (query) => (isPermissionAccessError(query.state.error) ? false : 60_000),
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
	automaticRefresh = true,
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
		refetchOnWindowFocus: automaticRefresh,
		refetchOnReconnect: automaticRefresh,
		staleTime: automaticRefresh ? 0 : Infinity,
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
