import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, parseApiResponse } from "@/lib/api-client";

export async function loadActivity(cursor?: string, signal?: AbortSignal, chatsOnly = false) {
	return parseApiResponse(
		chatsOnly
			? api.activity.chats.history.$get({ query: { cursor } }, { init: { signal } })
			: api.activity.$get({ query: { cursor } }, { init: { signal } }),
	);
}

export type ActivityData = Awaited<ReturnType<typeof loadActivity>>;

export type ActivityEntry = ActivityData["entries"][number];

const readOptions = {
	gcTime: 0,
	retry: (failures: number, error: Error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
};

/** Cursor-paginated snapshots provide history; viewer events and chat tails supply fresh previews. */
export function useActivity(viewerId: string | undefined, chatsOnly = false, enabled = true) {
	const qc = useQueryClient();
	const scope = chatsOnly ? "activity-chats" : "activity";
	const [saved, setSaved] = useState<{ viewerId: string; page: ActivityData } | null>(null);
	const [refreshVersion, setRefreshVersion] = useState(0);
	const anchor = saved && saved.viewerId === viewerId ? saved.page : null;

	const history = useActivityHistory(anchor, scope, viewerId, chatsOnly, enabled);
	const invalidCursor = isInvalidCursor(history.error);

	const head = useQuery({
		...readOptions,
		queryKey: [scope, viewerId, "head"],
		queryFn: ({ signal }) => loadActivity(undefined, signal, chatsOnly),
		enabled: !!viewerId && enabled,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		...liveReadRecovery(chatsOnly && !invalidCursor),
		refetchOnMount: false,
	});

	const refetchHead = head.refetch;

	const restartHistory = useCallback(
		async (isCurrent: () => boolean = () => true) => {
			const result = await refetchHead();

			if (!result.error && isCurrent()) {
				setSaved(null);
				qc.removeQueries({ queryKey: [scope, viewerId, "history"] });
				setRefreshVersion((version) => version + 1);
			}

			return result;
		},
		[refetchHead, qc, scope, viewerId],
	);

	useLiveCursorRecovery(chatsOnly && enabled && !!viewerId && invalidCursor, restartHistory);

	return {
		...head,
		data: combineActivityPages(head.data, anchor, history.data?.pages),
		hasMore: anchor ? !history.data || history.hasNextPage : !!head.data?.nextCursor,
		loadingMore: history.isFetching || (invalidCursor && head.isFetching),
		olderError: anchor ? history.error : null,
		refreshVersion,
		loadOlder: () => {
			if (!viewerId || history.isFetching || (invalidCursor && head.isFetching)) return;

			if (invalidCursor) {
				void restartHistory();

				return;
			}

			if (anchor) {
				if (!history.data || history.hasNextPage) void history.fetchNextPage();
			} else if (head.data?.nextCursor) setSaved({ viewerId, page: head.data });
		},
		refresh: async () => {
			const result = await restartHistory();

			if (result.error) throw result.error;
		},
	};
}

function useActivityHistory(
	anchor: ActivityData | null,
	scope: string,
	viewerId: string | undefined,
	chatsOnly: boolean,
	enabled: boolean,
) {
	return useInfiniteQuery({
		...readOptions,
		queryKey: [scope, viewerId, "history", anchor?.nextCursor],
		initialPageParam: anchor?.nextCursor ?? undefined,
		queryFn: ({ pageParam, signal }) => loadActivity(pageParam, signal, chatsOnly),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
		enabled: !!viewerId && enabled && !!anchor?.nextCursor,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
}

function isInvalidCursor(error: Error | null) {
	return error instanceof ApiError && error.code === "invalid_activity_cursor";
}

function useLiveCursorRecovery(
	enabled: boolean,
	restartHistory: (isCurrent: () => boolean) => Promise<{ error: Error | null }>,
) {
	useEffect(() => {
		if (!enabled) return;
		let stopped = false;
		let retry: ReturnType<typeof setTimeout> | undefined;

		const recover = async () => {
			const result = await restartHistory(() => !stopped);

			if (!stopped && result.error && retryLiveRead(result.error)) retry = setTimeout(recover, 15_000);
		};

		void recover();

		return () => {
			stopped = true;
			clearTimeout(retry);
		};
	}, [enabled, restartHistory]);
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

function retryLiveRead(error: Error | null) {
	return !(error instanceof ApiError) || error.status >= 500 || error.status === 429;
}

function liveReadRecovery(enabled: boolean) {
	return {
		refetchOnReconnect: enabled,
		refetchIntervalInBackground: false,
		refetchInterval: (query: { state: { status: string; error: Error | null } }) =>
			enabled && query.state.status === "error" && retryLiveRead(query.state.error) ? 15_000 : (false as const),
	};
}
