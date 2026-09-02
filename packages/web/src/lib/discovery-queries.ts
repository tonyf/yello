import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
import type { CreateConnectionRequest } from "@/lib/api-types";
import { invalidateRelationshipQueries, queryKeys } from "@/lib/queries";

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
