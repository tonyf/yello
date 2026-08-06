import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { PresenceSnapshotResponse } from "@/components/agents/types";
import { SERVER } from "@/components/agents/types";
import { api } from "@/lib/api-client";
import { queryKeys } from "@/lib/queries";

const RECONCILE_MS = 60_000;

class PresenceQueryError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "PresenceQueryError";
	}
}

export function usePresenceSnapshots(agentIds: string[], enabled = true) {
	const queryClient = useQueryClient();
	const agentIdsKey = Array.from(new Set(agentIds.filter(Boolean)))
		.sort()
		.join("\0");
	const sortedAgentIds = useMemo(() => (agentIdsKey ? agentIdsKey.split("\0") : []), [agentIdsKey]);
	const key = useMemo(() => queryKeys.presence.snapshots(sortedAgentIds), [sortedAgentIds]);

	const query = useQuery<PresenceSnapshotResponse>({
		queryKey: key,
		queryFn: async () => {
			const res = await api.presence.snapshots.$get({ query: { agentIds: sortedAgentIds.join(",") } });
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new PresenceQueryError((err as { error?: string }).error ?? "Failed to load presence", res.status);
			}
			return res.json() as Promise<PresenceSnapshotResponse>;
		},
		enabled: enabled && sortedAgentIds.length > 0,
		retry: (failureCount, error) =>
			!(error instanceof PresenceQueryError && error.status === 403) && failureCount < 3,
		staleTime: RECONCILE_MS,
		refetchInterval: (activeQuery) =>
			activeQuery.state.error instanceof PresenceQueryError && activeQuery.state.error.status === 403
				? false
				: RECONCILE_MS,
	});

	useEffect(() => {
		if (!enabled || !query.isSuccess || sortedAgentIds.length === 0 || typeof EventSource === "undefined") return;
		const params = new URLSearchParams();
		params.set("agentIds", sortedAgentIds.join(","));
		const source = new EventSource(`${SERVER}/api/presence/events?${params.toString()}`, { withCredentials: true });
		const parseSnapshot = (event: MessageEvent<string>) => {
			try {
				return JSON.parse(event.data) as PresenceSnapshotResponse;
			} catch {
				// Ignore malformed SSE payloads; the 60s reconciliation query is the source of repair.
				return null;
			}
		};
		const handleFullSnapshot = (event: MessageEvent<string>) => {
			const data = parseSnapshot(event);
			if (data) queryClient.setQueryData(key, data);
		};
		const handlePresenceDelta = (event: MessageEvent<string>) => {
			const data = parseSnapshot(event);
			if (!data) return;
			queryClient.setQueryData<PresenceSnapshotResponse>(key, (current) => mergePresenceDelta(current, data));
		};
		source.addEventListener("presence-initial", handleFullSnapshot);
		source.addEventListener("presence", handlePresenceDelta);
		source.addEventListener("presence-reconcile", handleFullSnapshot);
		return () => source.close();
	}, [enabled, key, query.isSuccess, queryClient, sortedAgentIds]);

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
