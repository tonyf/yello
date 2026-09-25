import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import type { PresenceSnapshotResponse } from "@/components/agents/types";
import { SERVER } from "@/components/agents/types";
import { ApiError, api, parseApiResponse } from "@/lib/api-client";
import { queryKeys } from "@/lib/queries";

const PresenceSnapshot = z.object({
	available: z.boolean(),
	asOf: z.string(),
	snapshots: z.array(
		z.object({
			agentId: z.string(),
			status: z.enum(["online", "offline", "unknown"]),
			state: z.enum(["active", "idle", "background"]).nullable(),
		}),
	),
});

const RECONCILE_MS = 60_000;

const STREAM_FRESHNESS_MS = 75_000;

// The presence API accepts at most this many agents per request or stream.
const PRESENCE_BATCH = 100;

/**
 * Presence for any number of agents. Each batch of 100 has its own snapshot
 * query and stream; the result merges whatever batches have loaded.
 */
export function usePresenceSnapshots(agentIds: string[], enabled = true) {
	const queryClient = useQueryClient();
	const [healthy, setHealthy] = useState<ReadonlySet<string>>(() => new Set());

	const agentIdsKey = Array.from(new Set(agentIds.filter(Boolean)))
		.sort()
		.join("\0");

	const batches = useMemo(() => {
		const ids = agentIdsKey ? agentIdsKey.split("\0") : [];

		return Array.from({ length: Math.ceil(ids.length / PRESENCE_BATCH) }, (_, index) =>
			ids.slice(index * PRESENCE_BATCH, (index + 1) * PRESENCE_BATCH),
		);
	}, [agentIdsKey]);

	const queries = useQueries({
		queries: batches.map((batch) => ({
			queryKey: queryKeys.presence.snapshots(batch),
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				parseApiResponse(
					api.presence.snapshots.$get({ query: { agentIds: batch.join(",") } }, { init: { signal } }),
				),
			enabled,
			retry: (failureCount: number, error: Error) =>
				!(error instanceof ApiError && error.status === 403) && failureCount < 3,
			staleTime: RECONCILE_MS,
			refetchInterval: (query: { state: { error: Error | null } }) =>
				(query.state.error instanceof ApiError && query.state.error.status === 403) || healthy.has(batch.join("\0"))
					? false
					: RECONCILE_MS,
		})),
	});

	// Streams open only for batches whose snapshot request was authorized.
	const streamed = batches
		.filter((_, index) => queries[index]?.isSuccess)
		.map((batch) => batch.join(","))
		.join(" ");

	useEffect(() => {
		if (!enabled || !streamed || typeof EventSource === "undefined") return;

		const closers = streamed.split(" ").map((ids) => {
			const batch = ids.split(",");
			const batchKey = batch.join("\0");
			const key = queryKeys.presence.snapshots(batch);
			const params = new URLSearchParams();
			params.set("agentIds", ids);

			const source = new EventSource(`${SERVER}/api/presence/events?${params.toString()}`, {
				withCredentials: true,
			});

			let freshness: ReturnType<typeof setTimeout> | undefined;

			const unhealthy = () => {
				clearTimeout(freshness);
				setHealthy((current) => {
					if (!current.has(batchKey)) return current;
					const next = new Set(current);
					next.delete(batchKey);

					return next;
				});
			};

			const parseSnapshot = (event: MessageEvent<string>) => {
				try {
					return PresenceSnapshot.parse(JSON.parse(event.data));
				} catch {
					// Resume REST repair until the stream supplies a valid full snapshot.
					unhealthy();

					return null;
				}
			};

			const handleFullSnapshot = (event: MessageEvent<string>) => {
				const data = parseSnapshot(event);

				if (!data) return;
				void queryClient.cancelQueries({ queryKey: key, exact: true });
				queryClient.setQueryData(key, data);
				setHealthy((current) => (current.has(batchKey) ? current : new Set(current).add(batchKey)));
				clearTimeout(freshness);
				// A silent or malformed stream must not disable repair indefinitely.
				freshness = setTimeout(() => {
					unhealthy();
					void queryClient.invalidateQueries({ queryKey: key, exact: true });
				}, STREAM_FRESHNESS_MS);
			};

			const handlePresenceDelta = (event: MessageEvent<string>) => {
				const data = parseSnapshot(event);

				if (!data) return;
				// A delta cannot replace the full subscription or its pending access check.
				queryClient.setQueryData<PresenceSnapshotResponse>(key, (current) => mergePresenceDelta(current, data));
			};

			source.addEventListener("error", unhealthy);
			source.addEventListener("presence-initial", handleFullSnapshot);
			source.addEventListener("presence", handlePresenceDelta);
			source.addEventListener("presence-reconcile", handleFullSnapshot);

			return () => {
				source.close();
				unhealthy();
			};
		});

		return () => {
			for (const close of closers) close();
		};
	}, [enabled, queryClient, streamed]);

	const loaded = queries.flatMap((query) => (query.data ? [query.data] : []));

	return {
		data: loaded.length
			? {
					available: loaded.every((snapshot) => snapshot.available),
					asOf: loaded[0]?.asOf ?? "",
					snapshots: loaded.flatMap((snapshot) => snapshot.snapshots),
				}
			: undefined,
		isError: queries.some((query) => query.isError),
		isFetching: queries.some((query) => query.isFetching),
		isSuccess: queries.length > 0 && queries.every((query) => query.isSuccess),
	};
}

export function mergePresenceDelta(
	current: PresenceSnapshotResponse | undefined,
	delta: PresenceSnapshotResponse,
): PresenceSnapshotResponse {
	if (!current || !delta.available) return delta;
	const changed = new Map(delta.snapshots.map((snapshot) => [snapshot.agentId, snapshot]));
	const snapshots = current.snapshots.map((snapshot) => changed.get(snapshot.agentId) ?? snapshot);

	for (const snapshot of delta.snapshots) {
		if (!current.snapshots.some((currentSnapshot) => currentSnapshot.agentId === snapshot.agentId)) {
			snapshots.push(snapshot);
		}
	}

	return { ...current, ...delta, snapshots };
}
