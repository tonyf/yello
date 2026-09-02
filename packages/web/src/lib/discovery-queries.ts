import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
import type { CreateConnectionRequest, OwnerScopeAgent } from "@/lib/api-types";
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

export function validOwnerSourceAgentId(agents: readonly OwnerScopeAgent[], sourceAgentId: string | null) {
	return agents.some((agent) => agent.agentId === sourceAgentId) ? sourceAgentId : null;
}

export function useConnections({
	viewerId,
	query,
	pageSize = 24,
	sourceAgentId,
}: {
	viewerId: string | null;
	query: string;
	pageSize?: number;
	sourceAgentId?: string | null;
}) {
	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(viewerId ?? "signed-out", query, pageSize, sourceAgentId ?? undefined),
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
		mutationFn: (body: CreateConnectionRequest) => parseApiResponse(api.connections.requests.$post({ json: body })),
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
