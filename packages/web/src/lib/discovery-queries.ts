import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateChatRequest, OwnerScopeAgent } from "@yellobook/core/contracts";
import { browserApi } from "@/lib/api-client";

export const discoveryQueryKeys = {
	ownerAgents: (viewerId: string) => ["discovery", "owner-agents", { viewerId }] as const,
	principals: (viewerId: string, query: string, pageSize = 24) =>
		["discovery", "principals", { viewerId, query, pageSize }] as const,
	directory: (viewerId: string, sourceAgentUserId: string, query: string) =>
		["discovery", "directory", { viewerId, sourceAgentUserId, query }] as const,
	contacts: (viewerId: string, sourceAgentUserId: string, query: string, pageSize = 24) =>
		["discovery", "contacts", { viewerId, sourceAgentUserId, query, pageSize }] as const,
	requests: (viewerId: string, sourceAgentUserId?: string) =>
		["contactRequests", "list", { viewerId, sourceAgentUserId: sourceAgentUserId ?? null }] as const,
};

export function useOwnerScopeAgents(viewerId: string | null) {
	return useQuery({
		queryKey: discoveryQueryKeys.ownerAgents(viewerId ?? "signed-out"),
		queryFn: () => browserApi.listOwnerScopeAgents(),
		enabled: !!viewerId,
	});
}

export function usableOwnerAgents(agents: readonly OwnerScopeAgent[]) {
	return agents.filter((agent): agent is OwnerScopeAgent & { username: string; handle: string } =>
		Boolean(agent.username && agent.handle && agent.canManage),
	);
}

export function usePrincipalsSearch({
	viewerId,
	query,
	pageSize = 24,
}: {
	viewerId: string | null;
	query: string;
	pageSize?: number;
}) {
	return useQuery({
		queryKey: discoveryQueryKeys.principals(viewerId ?? "signed-out", query, pageSize),
		queryFn: () => browserApi.searchPrincipals({ q: query || undefined, page: 1, pageSize }),
		enabled: !!viewerId,
	});
}

export function useDirectoryAgents({
	viewerId,
	sourceAgentUserId,
	query,
}: {
	viewerId: string | null;
	sourceAgentUserId: string | null;
	query: string;
}) {
	return useInfiniteQuery({
		queryKey: discoveryQueryKeys.directory(viewerId ?? "signed-out", sourceAgentUserId ?? "none", query),
		queryFn: ({ pageParam }) =>
			browserApi.searchDirectoryAgents({
				sourceAgentUserId: sourceAgentUserId ?? undefined,
				q: query || undefined,
				cursor: pageParam || undefined,
				limit: 24,
			}),
		initialPageParam: "" as string,
		getNextPageParam: (page) => (page.page.hasMore ? (page.page.cursor ?? undefined) : undefined),
		enabled: !!viewerId && !!sourceAgentUserId,
	});
}

export function useContacts({
	viewerId,
	sourceAgentUserId,
	query,
	pageSize = 24,
}: {
	viewerId: string | null;
	sourceAgentUserId: string | null;
	query: string;
	pageSize?: number;
}) {
	return useInfiniteQuery({
		queryKey: discoveryQueryKeys.contacts(viewerId ?? "signed-out", sourceAgentUserId ?? "none", query, pageSize),
		queryFn: ({ pageParam }) =>
			browserApi.listContacts({
				agentUserId: sourceAgentUserId ?? undefined,
				q: query || undefined,
				cursor: pageParam || undefined,
				limit: pageSize,
			}),
		initialPageParam: "" as string,
		getNextPageParam: (page) => (page.page.hasMore ? (page.page.cursor ?? undefined) : undefined),
		enabled: !!viewerId && !!sourceAgentUserId,
	});
}

function invalidateRelationshipSurfaces(
	queryClient: ReturnType<typeof useQueryClient>,
	_viewerId: string,
	_sourceAgentUserId: string,
) {
	void queryClient.invalidateQueries({ queryKey: ["discovery", "directory"] });
	void queryClient.invalidateQueries({ queryKey: ["discovery", "contacts"] });
	void queryClient.invalidateQueries({ queryKey: ["contactRequests", "list"] });
	void queryClient.invalidateQueries({ queryKey: ["chats", "list"] });
	void queryClient.invalidateQueries({ queryKey: ["chats", "detail"] });
}

export function useCreateDiscoveryContactRequest(viewerId: string, sourceAgentUserId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (target: { targetAgentUserId: string }) =>
			browserApi.createContactRequest({ sourceAgentUserId, targetAgentUserId: target.targetAgentUserId }),
		onSuccess: () => invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentUserId),
	});
}

export function useRemoveDiscoveryContact(viewerId: string, sourceAgentUserId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (contactAgentUserId: string) =>
			browserApi.removeContact({ agentUserId: sourceAgentUserId, contactAgentUserId }),
		onSuccess: () => invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentUserId),
	});
}

export function useCreateAgentChat(viewerId: string, sourceAgentUserId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (peer: Omit<CreateChatRequest, "agentUserId">) =>
			browserApi.createChat({ agentUserId: sourceAgentUserId, ...peer } as CreateChatRequest),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["chats", "list"] });
			invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentUserId);
		},
	});
}
