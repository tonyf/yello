import { useInfiniteQuery } from "@tanstack/react-query";
import { connectionCards } from "@/components/activity/friend-request";
import { api, parseApiResponse } from "./api-client";
import { useConnections } from "./discovery-queries";
import { queryKeys } from "./queries";

function useRequestPages(direction: "incoming" | "outgoing", viewerId: string | undefined) {
	return useInfiniteQuery({
		// Keep relationship invalidation, but never share an InfiniteData cache with the flat request hook.
		queryKey: [...queryKeys.connectionRequests.list(direction, viewerId, "all"), "pages"],
		queryFn: ({ pageParam, signal }) =>
			parseApiResponse(
				api.connections.requests.$get(
					{
						query: { direction, scope: "all", page: String(pageParam), pageSize: "50" },
					},
					{ init: { signal } },
				),
			),
		initialPageParam: 1,
		getNextPageParam: (page) => (page.pagination.hasMore ? page.pagination.page + 1 : undefined),
		enabled: !!viewerId,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
}

export function useActivityContacts(viewerId: string | undefined, activeOrganizationId?: string | null) {
	const connections = useConnections({
		viewerId: viewerId ?? null,
		query: "",
		activeOrganizationId,
		automaticRefresh: false,
	});

	const incoming = useRequestPages("incoming", viewerId);
	const outgoing = useRequestPages("outgoing", viewerId);
	const queries = [connections, incoming, outgoing];
	const requests = [...(incoming.data?.pages ?? []), ...(outgoing.data?.pages ?? [])].flatMap((page) => page.data);

	const friends = connectionCards(connections.data?.pages.flatMap((page) => page.data) ?? [], [
		...new Map(requests.map((request) => [request.id, request])).values(),
	]);

	return {
		friends,
		isPending: queries.some((query) => query.isPending),
		isError: queries.some((query) => query.isError),
		hasNextPage: queries.some((query) => query.hasNextPage),
		loadingMore: queries.some((query) => query.isFetchingNextPage),
		olderError: queries.some((query) => query.isFetchNextPageError),
		refresh: async () => {
			await Promise.all(queries.map((query) => query.refetch({ throwOnError: true })));
		},
		loadMore: () => {
			for (const query of queries) if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
		},
	};
}
