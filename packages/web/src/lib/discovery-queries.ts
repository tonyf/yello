import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, parseApiResponse } from "@/lib/api-client";
import { invalidateRelationshipQueries, queryKeys } from "@/lib/queries";

export function useConnections({
	viewerId,
	query,
	activeOrganizationId,
	pageSize = 24,
	sourceAgentId,
}: {
	viewerId: string | null;
	query: string;
	activeOrganizationId?: string | null;
	pageSize?: number;
	sourceAgentId?: string | null;
}) {
	const normalizedQuery = query.trim().toLowerCase();

	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(
			viewerId ?? "signed-out",
			normalizedQuery,
			pageSize,
			sourceAgentId ?? undefined,
			activeOrganizationId,
		),
		queryFn: ({ pageParam, signal }) =>
			parseApiResponse(
				api.connections.$get(
					{
						query: {
							...(normalizedQuery ? { q: normalizedQuery } : {}),
							...(sourceAgentId ? { sourceAgentId } : {}),
							page: String(pageParam),
							pageSize: String(pageSize),
						},
					},
					{ init: { signal } },
				),
			),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		placeholderData: (previousData, previousQuery) => {
			const previousScope = previousQuery?.queryKey[2] as
				| { activeOrganizationId?: string | null; sourceAgentId?: string | null; viewerId?: string }
				| undefined;
			return previousScope?.viewerId === (viewerId ?? "signed-out") &&
				previousScope.activeOrganizationId === activeOrganizationId &&
				previousScope.sourceAgentId === (sourceAgentId ?? undefined)
				? previousData
				: undefined;
		},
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
