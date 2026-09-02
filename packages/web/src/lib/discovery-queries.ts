import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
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
	const normalizedQuery = query.trim().toLowerCase();

	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(viewerId ?? "signed-out", normalizedQuery, pageSize),
		queryFn: ({ pageParam, signal }) =>
			parseApiResponse(
				api.connections.$get(
					{
						query: {
							...(normalizedQuery ? { q: normalizedQuery } : {}),
							page: String(pageParam),
							pageSize: String(pageSize),
						},
					},
					{ init: { signal } },
				),
			),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		placeholderData: keepPreviousData,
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

export function useConnectionRequestTarget({
	username,
	viewerId,
	enabled = true,
}: {
	username: string | undefined;
	viewerId: string | null;
	enabled?: boolean;
}) {
	const normalizedUsername = username?.trim().toLowerCase() ?? "";

	return useQuery({
		queryKey: queryKeys.connectionRequests.lookup(viewerId ?? "signed-out", normalizedUsername),
		queryFn: ({ signal }) =>
			parseApiResponse(
				api.connections.requests.lookup[":username"].$get(
					{ param: { username: normalizedUsername } },
					{ init: { signal } },
				),
			),
		enabled: enabled && !!viewerId && !!normalizedUsername,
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
