import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { api, parseApiResponse } from "@/lib/api-client";
import { invalidateRelationshipQueries, queryKeys } from "@/lib/queries";

const discoveryQueryKeys = {
	ownerAgents: (viewerId: string) => ["discovery", "owner-agents", { viewerId }] as const,
};

export function useOwnerScopeAgents(viewerId: string | null, ownerHandle: string | undefined) {
	return useQuery({
		queryKey: discoveryQueryKeys.ownerAgents(viewerId ?? "signed-out"),
		queryFn: async () =>
			(await parseApiResponse(api.profiles[":handle"].$get({ param: { handle: ownerHandle ?? "" } }))).agents,
		enabled: !!viewerId && !!ownerHandle,
	});
}

export function manageableOwnerAgents(agents: readonly OwnerScopeAgent[]) {
	return agents;
}

export function useConnections({
	viewerId,
	query,
	sourceAgentId,
	pageSize = 24,
}: {
	viewerId: string | null;
	query: string;
	sourceAgentId?: string | null;
	pageSize?: number;
}) {
	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(viewerId ?? "signed-out", query, pageSize, sourceAgentId),
		queryFn: ({ pageParam }) =>
			parseApiResponse(
				api.connections.$get({
					query: {
						...(query ? { q: query } : {}),
						...(sourceAgentId ? { sourceAgentId } : {}),
						page: String(pageParam),
						pageSize: String(pageSize),
					},
				}),
			),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		enabled: !!viewerId,
	});
}

export function useCreateDiscoveryConnectionRequest() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (target: { username: string }) => parseApiResponse(api.connections.requests.$post({ json: target })),
		onSuccess: () => invalidateRelationshipQueries(queryClient),
	});
}

export function useRemoveDiscoveryConnection() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (peerUserId: string) =>
			parseApiResponse(api.connections[":peerUserId"].$delete({ param: { peerUserId } })),
		onSuccess: () => invalidateRelationshipQueries(queryClient),
	});
}

export function useCreateAgentChat() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ sourceAgentId, peerAgentId }: { sourceAgentId: string; peerAgentId: string }) =>
			parseApiResponse(api.chats.$post({ json: { fromAgentId: sourceAgentId, toAgentId: peerAgentId } })),
		onSuccess: () => invalidateRelationshipQueries(queryClient),
	});
}
