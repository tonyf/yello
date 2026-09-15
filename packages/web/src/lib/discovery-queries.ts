import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api, parseApiResponse } from "@/lib/api-client";
import type { ConnectionListPage, ConnectionPolicy, CreateConnectionRequest } from "@/lib/api-types";
import { invalidateRelationshipQueries, queryKeys } from "@/lib/queries";

export function useConnections({
	viewerId,
	query,
	activeOrganizationId,
	pageSize = 24,
	automaticRefresh = true,
	scope = "all",
}: {
	viewerId: string | null;
	query: string;
	activeOrganizationId?: string | null;
	pageSize?: number;
	automaticRefresh?: boolean;
	scope?: "all" | "direct";
}) {
	const normalizedQuery = query.trim().toLowerCase();

	return useInfiniteQuery({
		queryKey: queryKeys.connections.list(
			viewerId ?? "signed-out",
			normalizedQuery,
			pageSize,
			activeOrganizationId,
			scope,
		),
		queryFn: ({ pageParam, signal }) =>
			parseApiResponse(
				api.connections.$get(
					{
						query: {
							q: normalizedQuery || undefined,
							scope: scope === "direct" ? "direct" : undefined,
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
			const previousScope = z
				.object({
					activeOrganizationId: z.string().nullable().optional(),
					viewerId: z.string().optional(),
					scope: z.enum(["all", "direct"]).optional(),
				})
				.optional()
				.catch(undefined)
				.parse(previousQuery?.queryKey[2]);

			return previousScope?.viewerId === (viewerId ?? "signed-out") &&
				previousScope.scope === scope &&
				previousScope.activeOrganizationId === activeOrganizationId
				? previousData
				: undefined;
		},
		enabled: !!viewerId,
		refetchOnWindowFocus: automaticRefresh,
		refetchOnReconnect: automaticRefresh,
		staleTime: automaticRefresh ? 0 : Infinity,
	});
}

/**
 * Loads sender-specific chat eligibility independently from the stable,
 * paginated connection list. Missing entries are still loading or failed and
 * must not enable chat actions.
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
										{ json: { sourceAgentId, peerUserIds } },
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

export function useConnectionPreference({ peerUserId, viewerId }: { peerUserId: string; viewerId: string }) {
	return useQuery({
		queryKey: queryKeys.connections.preference(viewerId, peerUserId),
		queryFn: ({ signal }) =>
			parseApiResponse(
				api.connections[":peerUserId"].preferences.$get({ param: { peerUserId } }, { init: { signal } }),
			),
	});
}

export function useUpdateConnectionPreference({ peerUserId, viewerId }: { peerUserId: string; viewerId: string }) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: (policy: ConnectionPolicy) =>
			parseApiResponse(api.connections[":peerUserId"].$patch({ param: { peerUserId }, json: { policy } })),
		onSuccess: (preference) => {
			queryClient.setQueryData(queryKeys.connections.preference(viewerId, peerUserId), preference);
			// Inactive queries retain old data after invalidation and can seed a remounted
			// policy form before their refetch completes. Evict those stale snapshots.
			queryClient.removeQueries({ queryKey: queryKeys.chats.policies(), type: "inactive" });
			void queryClient.invalidateQueries({ queryKey: queryKeys.chats.policies() });
		},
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
