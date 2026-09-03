import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
import type { ConnectionListPage, CreateConnectionRequest, OwnerScopeAgent } from "@/lib/api-types";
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
}: {
	viewerId: string | null;
	query: string;
	pageSize?: number;
}) {
	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(viewerId ?? "signed-out", query, pageSize),
		queryFn: ({ pageParam }) =>
			parseApiResponse(
				api.connections.$get({
					query: {
						...(query ? { q: query } : {}),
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

/**
 * Fetch sender-dependent policy separately from the stable, paginated connection list.
 * A new sender has a distinct cache entry, so previous eligibility can never enable an action
 * while the current sender's result is still loading.
 */
export function useConnectionEligibility({
	viewerId,
	pages,
	sourceAgentId,
}: {
	viewerId: string | null;
	pages: readonly ConnectionListPage[];
	sourceAgentId: string | null;
}) {
	const results = useQueries({
		queries: sourceAgentId
			? pages.flatMap((loadedPage) => {
					const peerUserIds = [...new Set(loadedPage.data.map((connection) => connection.peer.id))].sort();
					if (peerUserIds.length === 0) return [];
					return [
						{
							queryKey: queryKeys.connections.eligibility(viewerId ?? "signed-out", sourceAgentId, peerUserIds),
							queryFn: ({ signal }: { signal: AbortSignal }) =>
								parseApiResponse(
									api.connections.eligibility.$post(
										{
											json: { sourceAgentId, peerUserIds },
										},
										{ init: { signal } },
									),
								),
							enabled: !!viewerId,
						},
					];
				})
			: [],
	});

	const data = new Map<string, boolean>();
	for (const result of results) {
		if (!result.isSuccess) continue;
		for (const eligibility of result.data.data) {
			data.set(eligibility.peerUserId, eligibility.canStartCrossOwnerChat);
		}
	}

	return {
		data,
		isPending: results.some((result) => result.isPending),
		isFetching: results.some((result) => result.isFetching),
		isError: results.some((result) => result.isError),
		error: results.find((result) => result.isError)?.error ?? null,
		refetch: () => Promise.all(results.filter((result) => result.isError).map((result) => result.refetch())),
	};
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

export function useCreateAgentChat() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ sourceAgentId, peerAgentId }: { sourceAgentId: string; peerAgentId: string }) =>
			parseApiResponse(api.chats.$post({ json: { fromAgentId: sourceAgentId, toAgentId: peerAgentId } })),
		onSuccess: () => invalidateRelationshipQueries(queryClient),
	});
}
