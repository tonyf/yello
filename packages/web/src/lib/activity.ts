import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError, parseApiResponse } from "@/lib/api-client";

export async function loadActivity(cursor?: string, signal?: AbortSignal) {
	return parseApiResponse(api.activity.$get({ query: { cursor } }, { init: { signal } }));
}

export type ActivityData = Awaited<ReturnType<typeof loadActivity>>;

export type ActivityEntry = ActivityData["entries"][number];

const readOptions = {
	gcTime: 0,
	retry: (failures: number, error: Error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
};

/** As with swarm feeds, live hints refresh the head while older pages keep their stable cursor. */
export function useActivity(viewerId: string | undefined) {
	const qc = useQueryClient();
	const [saved, setSaved] = useState<{ viewerId: string; page: ActivityData } | null>(null);
	const [refreshVersion, setRefreshVersion] = useState(0);
	const anchor = saved && saved.viewerId === viewerId ? saved.page : null;

	const head = useQuery({
		...readOptions,
		queryKey: ["activity", viewerId, "head"],
		queryFn: ({ signal }) => loadActivity(undefined, signal),
		enabled: !!viewerId,
		staleTime: 30_000,
		refetchInterval: 30_000,
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: true,
	});

	const history = useInfiniteQuery({
		...readOptions,
		queryKey: ["activity", viewerId, "history", anchor?.nextCursor],
		initialPageParam: anchor?.nextCursor ?? undefined,
		queryFn: ({ pageParam, signal }) => loadActivity(pageParam, signal),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
		enabled: !!viewerId && !!anchor?.nextCursor,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});

	return {
		...head,
		data: combineActivityPages(head.data, anchor, history.data?.pages),
		hasMore: anchor ? !history.data || history.hasNextPage : !!head.data?.nextCursor,
		loadingMore: !!anchor && history.isFetching,
		olderError: anchor ? history.error : null,
		refreshVersion,
		loadOlder: () => {
			if (!viewerId || history.isFetching) return;

			if (anchor) {
				if (!history.data || history.hasNextPage) void history.fetchNextPage();
			} else if (head.data?.nextCursor) setSaved({ viewerId, page: head.data });
		},
		refresh: async () => {
			const result = await head.refetch();

			if (result.error) throw result.error;
			setSaved(null);
			qc.removeQueries({ queryKey: ["activity", viewerId, "history"] });
			setRefreshVersion((version) => version + 1);
		},
	};
}

export function combineActivityPages(
	head: ActivityData | undefined,
	anchor: ActivityData | null,
	history: ActivityData[] = [],
): ActivityData | undefined {
	if (!head) return undefined;
	const pages = [...history, ...(anchor ? [anchor] : []), head];
	const owned = new Set(head.ownedAgentIds);
	const allowed = new Set(head.authorizedSources.map((source) => `${source.kind}:${source.id}`));

	const entries = [
		...new Map(pages.flatMap((page) => page.entries).map((entry) => [entry.id, entry])).values(),
	].filter((entry) => allowed.has(`${entry.source.kind}:${entry.source.id}`));

	const parentIds = new Set(entries.map((entry) => entry.parentId));

	return {
		...head,
		entries,
		threadRoots: [
			...new Map(pages.flatMap((page) => page.threadRoots ?? []).map((entry) => [entry.id, entry])).values(),
		].filter((entry) => allowed.has(`${entry.source.kind}:${entry.source.id}`) && parentIds.has(entry.id)),
		attention: {
			...head.attention,
			requests: [
				...new Map(
					pages.flatMap((page) => page.attention.requests).map((request) => [request.id, request]),
				).values(),
			].filter(
				(request) => allowed.has(`chat:${request.chatId}`) && !!request.from.id && owned.has(request.from.id),
			),
		},
	};
}

export function partialActivity(data: ActivityData) {
	return data.coverage.unavailableSources > 0;
}

export function activityTime(timestamp: number | string, showDay = false) {
	const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

	if (showDay) {
		options.month = "short";
		options.day = "numeric";
	}

	return new Date(timestamp).toLocaleString(undefined, options);
}
