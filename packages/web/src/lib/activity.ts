import { useQuery } from "@tanstack/react-query";
import { api, ApiError, parseApiResponse } from "@/lib/api-client";

export type ActivityWindow = "1h" | "24h" | "7d";

export async function loadActivity(window: ActivityWindow, signal?: AbortSignal) {
	return parseApiResponse(api.activity.$get({ query: { window } }, { init: { signal } }));
}

export type ActivityData = Awaited<ReturnType<typeof loadActivity>>;

export type ActivityEntry = ActivityData["entries"][number];

export function useActivity(viewerId: string | undefined, window: ActivityWindow, autoRefresh: boolean) {
	return useQuery({
		queryKey: ["activity", viewerId, window],
		queryFn: ({ signal }) => loadActivity(window, signal),
		enabled: !!viewerId,
		staleTime: 30_000,
		gcTime: 0,
		refetchInterval: autoRefresh ? 30_000 : false,
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: autoRefresh,
		retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
	});
}

export type ActivityFilters = { kind: "all" | "chat" | "swarm"; agent: string; source: string; search: string };

export const EMPTY_ACTIVITY_FILTERS: ActivityFilters = { kind: "all", agent: "all", source: "all", search: "" };

export function filterActivity(entries: ActivityEntry[], filters: ActivityFilters) {
	const search = filters.search.trim().toLocaleLowerCase();

	return entries.filter(
		(entry) =>
			(filters.kind === "all" || entry.source.kind === filters.kind) &&
			(filters.agent === "all" || entry.from.id === filters.agent || entry.to.id === filters.agent) &&
			(filters.source === "all" || entry.source.id === filters.source) &&
			(!search ||
				[entry.preview, entry.from.name, entry.to.name, entry.source.name].some((text) =>
					text.toLocaleLowerCase().includes(search),
				)),
	);
}

export type ActivityBucket = { from: number; to: number; chat: number; swarm: number };

export function activityBuckets(
	entries: ActivityEntry[],
	from: string,
	to: string,
	window: ActivityWindow,
): ActivityBucket[] {
	const start = Date.parse(from),
		end = Date.parse(to);

	const width = { "1h": 300_000, "24h": 1_800_000, "7d": 21_600_000 }[window];
	const alignedStart = Math.floor(start / width) * width;
	const count = Math.floor((end - alignedStart) / width) + 1;

	const buckets = Array.from({ length: count }, (_, i) => ({
		from: alignedStart + width * i,
		to: alignedStart + width * (i + 1),
		chat: 0,
		swarm: 0,
	}));

	for (const entry of entries) {
		const timestamp = Date.parse(entry.occurredAt);

		if (timestamp < start || timestamp > end || !Number.isFinite(timestamp)) continue;
		const index = Math.min(count - 1, Math.floor((timestamp - alignedStart) / width));
		buckets[index][entry.source.kind]++;
	}

	return buckets;
}

export function activityParticipants(entries: ActivityEntry[]) {
	const agents = new Map<string, ActivityEntry["from"]>();

	for (const entry of entries)
		for (const actor of [entry.from, entry.to]) {
			if (actor.kind === "agent" && actor.id) agents.set(actor.id, actor);
		}

	return [...agents.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function activitySources(entries: ActivityEntry[]) {
	const sources = new Map<string, { source: ActivityEntry["source"]; count: number }>();

	for (const entry of entries) {
		const current = sources.get(entry.source.id);

		if (current) current.count++;
		else sources.set(entry.source.id, { source: entry.source, count: 1 });
	}

	return [...sources.values()].sort((a, b) => b.count - a.count || a.source.name.localeCompare(b.source.name));
}

export function partialActivity(data: ActivityData) {
	const coverage = data.coverage;

	return (
		coverage.limitedSources > 0 ||
		coverage.unavailableSources > 0 ||
		coverage.sourceLimitReached ||
		coverage.omittedEntries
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
