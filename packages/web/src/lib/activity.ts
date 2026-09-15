import { useQuery } from "@tanstack/react-query";
import { api, ApiError, parseApiResponse } from "@/lib/api-client";

export type ActivityWindow = "1h" | "24h" | "7d";

export async function loadActivity(window: ActivityWindow, signal?: AbortSignal) {
	return parseApiResponse(api.activity.$get({ query: { window } }, { init: { signal } }));
}

export type ActivityData = Awaited<ReturnType<typeof loadActivity>>;

export type ActivityEntry = ActivityData["entries"][number];

export function useActivity(viewerId: string | undefined, window: ActivityWindow) {
	return useQuery({
		queryKey: ["activity", viewerId, window],
		queryFn: ({ signal }) => loadActivity(window, signal),
		enabled: !!viewerId,
		staleTime: 30_000,
		gcTime: 0,
		refetchInterval: 30_000,
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: true,
		retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
	});
}

export function partialActivity(data: ActivityData) {
	const coverage = data.coverage;

	return (
		coverage.limitedSources > 0 ||
		coverage.unavailableSources > 0 ||
		coverage.sourceLimitReached ||
		coverage.omittedEntries ||
		data.attention.hasMore
	);
}

export function activityTime(timestamp: number | string, showDay = false) {
	const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

	if (showDay) {
		options.month = "short";
		options.day = "numeric";
	}

	return new Date(timestamp).toLocaleString(undefined, options);
}
