import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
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
		queries: batches.map((batch) => presenceBatchQuery(batch, enabled, healthy.has(batch.join("\0")))),
		combine: combinePresenceBatches,
	});

	// Streams open only for batches whose snapshot request was authorized.
	const streamed = batches
		.filter((_, index) => queries.succeeded[index])
		.map((batch) => batch.join(","))
		.join(" ");

	const streams = useRef(new Map<string, () => void>());

	// Each batch keeps its own stream: opening, closing, or failing one never reopens another.
	useEffect(() => {
		const open = streams.current;
		const wanted = new Set(enabled && streamed && typeof EventSource !== "undefined" ? streamed.split(" ") : []);

		for (const [ids, close] of open) {
			if (wanted.has(ids)) continue;
			close();
			open.delete(ids);
		}

		for (const ids of wanted) {
			if (open.has(ids)) continue;
			open.set(ids, openPresenceStream(ids, queryClient, setHealthy));
		}
	}, [enabled, queryClient, streamed]);

	useEffect(() => {
		const open = streams.current;

		return () => {
			for (const close of open.values()) close();
			open.clear();
		};
	}, []);

	return queries;
}

/** Merge batch results. A failed or unavailable batch leaves only its own agents unknown. */
function combinePresenceBatches(results: UseQueryResult<PresenceSnapshotResponse>[]) {
	const loaded = results.flatMap((query) => (query.data?.available && !query.isError ? [query.data] : []));
	const fallback = results.find((query) => query.data)?.data;

	return {
		data: loaded.length
			? { available: true, asOf: loaded[0]?.asOf ?? "", snapshots: loaded.flatMap((batch) => batch.snapshots) }
			: fallback && { ...fallback, available: false, snapshots: [] },
		isError: results.length > 0 && results.every((query) => query.isError),
		isFetching: results.some((query) => query.isFetching),
		isSuccess: results.length > 0 && results.every((query) => query.isSuccess),
		succeeded: results.map((query) => query.isSuccess),
	};
}

/** One batch's snapshot request. A healthy stream or an access denial stops its polling. */
function presenceBatchQuery(batch: string[], enabled: boolean, streaming: boolean) {
	return {
		queryKey: queryKeys.presence.snapshots(batch),
		queryFn: ({ signal }: { signal: AbortSignal }) =>
			parseApiResponse(api.presence.snapshots.$get({ query: { agentIds: batch.join(",") } }, { init: { signal } })),
		enabled,
		retry: (failureCount: number, error: Error) =>
			!(error instanceof ApiError && error.status === 403) && failureCount < 3,
		staleTime: RECONCILE_MS,
		refetchInterval: (query: { state: { error: Error | null } }) =>
			(query.state.error instanceof ApiError && query.state.error.status === 403) || streaming
				? false
				: RECONCILE_MS,
	};
}

/** One batch's live stream. Full snapshots mark it healthy, which pauses its REST polling. */
function openPresenceStream(
	ids: string,
	queryClient: ReturnType<typeof useQueryClient>,
	setHealthy: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void,
) {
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
