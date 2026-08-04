import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateChatRequest, OwnerScopeAgent } from "@yellobook/core/contracts";
import { browserApi } from "@/lib/api-client";

export const discoveryQueryKeys = {
	ownerAgents: (viewerId: string) => ["discovery", "owner-agents", { viewerId }] as const,
	directory: (viewerId: string, query: string) => ["discovery", "directory", { viewerId, query }] as const,
	contacts: (viewerId: string, sourceAgentId: string, query: string, pageSize = 24) =>
		["discovery", "contacts", { viewerId, sourceAgentId, query, pageSize }] as const,
	requests: (viewerId: string, sourceAgentId?: string) =>
		["contactRequests", "list", { viewerId, sourceAgentId: sourceAgentId ?? null }] as const,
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

export function useDirectoryAgents({ viewerId, query }: { viewerId: string | null; query: string }) {
	return useInfiniteQuery({
		queryKey: discoveryQueryKeys.directory(viewerId ?? "signed-out", query),
		queryFn: ({ pageParam }) =>
			browserApi.searchProfiles({
				q: query || undefined,
				page: pageParam,
				pageSize: 24,
			}),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		enabled: !!viewerId,
	});
}

export function useContacts({
	viewerId,
	sourceAgentId,
	query,
	pageSize = 24,
}: {
	viewerId: string | null;
	sourceAgentId: string | null;
	query: string;
	pageSize?: number;
}) {
	return useInfiniteQuery({
		queryKey: discoveryQueryKeys.contacts(viewerId ?? "signed-out", sourceAgentId ?? "none", query, pageSize),
		queryFn: ({ pageParam }) =>
			browserApi.listContacts({
				agentId: sourceAgentId ?? undefined,
				q: query || undefined,
				cursor: pageParam || undefined,
				limit: pageSize,
			}),
		initialPageParam: "" as string,
		getNextPageParam: (page) => (page.page.hasMore ? (page.page.cursor ?? undefined) : undefined),
		enabled: !!viewerId && !!sourceAgentId,
	});
}

function invalidateRelationshipSurfaces(
	queryClient: ReturnType<typeof useQueryClient>,
	_viewerId: string,
	_sourceAgentId: string,
) {
	void queryClient.invalidateQueries({ queryKey: ["discovery", "directory"] });
	void queryClient.invalidateQueries({ queryKey: ["discovery", "contacts"] });
	void queryClient.invalidateQueries({ queryKey: ["contactRequests", "list"] });
	void queryClient.invalidateQueries({ queryKey: ["chats", "list"] });
	void queryClient.invalidateQueries({ queryKey: ["chats", "detail"] });
}

export function useCreateDiscoveryContactRequest(viewerId: string, sourceAgentId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (target: { targetAgentId: string }) =>
			browserApi.createContactRequest({ sourceAgentId, targetAgentId: target.targetAgentId }),
		onSuccess: () => invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentId),
	});
}

export function useRemoveDiscoveryContact(viewerId: string, sourceAgentId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (contactAgentId: string) => browserApi.removeContact({ agentId: sourceAgentId, contactAgentId }),
		onSuccess: () => invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentId),
	});
}

export function useCreateAgentChat(viewerId: string, sourceAgentId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (peer: { peerAgentId: string }) =>
			browserApi.createChat({ agentAId: sourceAgentId, agentBId: peer.peerAgentId } satisfies CreateChatRequest),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["chats", "list"] });
			invalidateRelationshipSurfaces(queryClient, viewerId, sourceAgentId);
		},
	});
}
