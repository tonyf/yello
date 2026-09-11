import { useQuery, useQueryClient } from "@tanstack/react-query";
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

export function usePresenceSnapshots(agentIds: string[], enabled = true) {
	const queryClient = useQueryClient();
	const [healthyKey, setHealthyKey] = useState<string | null>(null);

	const agentIdsKey = Array.from(new Set(agentIds.filter(Boolean)))
		.sort()
		.join("\0");

	const sortedAgentIds = useMemo(() => (agentIdsKey ? agentIdsKey.split("\0") : []), [agentIdsKey]);
	const key = useMemo(() => queryKeys.presence.snapshots(sortedAgentIds), [sortedAgentIds]);

	const query = useQuery<PresenceSnapshotResponse>({
		queryKey: key,
		queryFn: ({ signal }) =>
			parseApiResponse(
				api.presence.snapshots.$get({ query: { agentIds: sortedAgentIds.join(",") } }, { init: { signal } }),
			),
		enabled: enabled && sortedAgentIds.length > 0,
		retry: (failureCount, error) => !(error instanceof ApiError && error.status === 403) && failureCount < 3,
		staleTime: RECONCILE_MS,
		refetchInterval: (activeQuery) =>
			(activeQuery.state.error instanceof ApiError && activeQuery.state.error.status === 403) ||
			healthyKey === agentIdsKey
				? false
				: RECONCILE_MS,
	});

	useEffect(() => {
		if (!enabled || !query.isSuccess || sortedAgentIds.length === 0 || typeof EventSource === "undefined") return;
		const params = new URLSearchParams();
		params.set("agentIds", sortedAgentIds.join(","));
		const source = new EventSource(`${SERVER}/api/presence/events?${params.toString()}`, { withCredentials: true });

		let freshness: ReturnType<typeof setTimeout> | undefined;

		const unhealthy = () => {
			clearTimeout(freshness);
			setHealthyKey(null);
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
			setHealthyKey(agentIdsKey);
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
	}, [agentIdsKey, enabled, key, query.isSuccess, queryClient, sortedAgentIds]);

	return query;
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
