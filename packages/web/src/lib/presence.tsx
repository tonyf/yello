import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type {
	ChatPresenceParticipant,
	ChatPresenceState,
	PresenceSession,
	PresenceSnapshot,
	PresenceSnapshotResponse,
} from "@/components/agents/types";
import { SERVER } from "@/components/agents/types";
import { queryKeys } from "@/lib/queries";

type PresenceContextValue = {
	setContextChatId: (chatId: string | null) => void;
};

const PresenceContext = createContext<PresenceContextValue | null>(null);
const RECONCILE_MS = 60_000;
const IDLE_AFTER_MS = 60_000;

class PresenceQueryError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "PresenceQueryError";
	}
}

export function PresenceProvider({ children }: { children: ReactNode }) {
	const [contextChatId, setContextChatId] = useState<string | null>(null);
	const contextChatIdRef = useRef<string | null>(null);
	const stateRef = useRef<ChatPresenceState>("active");
	const leaseRef = useRef<PresenceSession | null>(null);
	const tokenRef = useRef<string | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const inFlightRef = useRef<Promise<void> | null>(null);
	const publishRequestedRef = useRef(false);

	const nextHeartbeatMs = useCallback(() => {
		return (leaseRef.current?.heartbeatIntervalSeconds ?? 20) * 1000;
	}, []);

	const publishPresenceOnce = useCallback(async () => {
		const body = JSON.stringify({
			state: stateRef.current,
			context: contextChatIdRef.current ? { chatId: contextChatIdRef.current } : null,
		});
		try {
			if (!leaseRef.current || !tokenRef.current) {
				const res = await fetch(`${SERVER}/api/presence/sessions`, {
					method: "POST",
					credentials: "include",
					headers: { "Content-Type": "application/json" },
					body,
				});
				if (!res.ok) return;
				leaseRef.current = (await res.json()) as PresenceSession;
				tokenRef.current = leaseRef.current.token;
				return;
			}
			const res = await fetch(`${SERVER}/api/presence/sessions/${encodeURIComponent(leaseRef.current.sessionId)}`, {
				method: "PUT",
				credentials: "include",
				headers: {
					"Content-Type": "application/json",
					"x-presence-token": tokenRef.current,
				},
				body,
			});
			if (res.status === 401 || res.status === 403) {
				const staleLease = leaseRef.current;
				const staleToken = tokenRef.current;
				leaseRef.current = null;
				tokenRef.current = null;
				if (res.status === 403 && staleLease && staleToken) {
					void fetch(`${SERVER}/api/presence/sessions/${encodeURIComponent(staleLease.sessionId)}`, {
						method: "DELETE",
						credentials: "include",
						headers: { "x-presence-token": staleToken },
					}).catch(() => {});
				}
				publishRequestedRef.current = true;
				return;
			}
			const rotated = res.headers.get("x-presence-token");
			if (rotated) tokenRef.current = rotated;
		} catch {
			// Presence is advisory; the dashboard should keep working if Redis/API presence is unavailable.
		}
	}, []);

	const publishPresence = useCallback(() => {
		publishRequestedRef.current = true;
		if (inFlightRef.current) return inFlightRef.current;
		inFlightRef.current = (async () => {
			while (publishRequestedRef.current) {
				publishRequestedRef.current = false;
				await publishPresenceOnce();
			}
		})().finally(() => {
			inFlightRef.current = null;
			if (publishRequestedRef.current) void publishPresence();
		});
		return inFlightRef.current;
	}, [publishPresenceOnce]);

	useEffect(() => {
		contextChatIdRef.current = contextChatId;
		if (leaseRef.current || inFlightRef.current) void publishPresence();
	}, [contextChatId, publishPresence]);

	useEffect(() => {
		if (typeof document === "undefined") return;
		let stopped = false;

		function setState(next: ChatPresenceState) {
			if (stateRef.current === next) return;
			stateRef.current = next;
			void publishPresence();
		}

		function updateFromVisibility() {
			if (document.visibilityState === "visible") {
				markActive();
			} else {
				if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
				setState("background");
			}
		}

		function markActive() {
			if (document.visibilityState !== "visible") return;
			setState("active");
			if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
			idleTimerRef.current = setTimeout(() => setState("idle"), IDLE_AFTER_MS);
		}

		function schedule(delayMs: number) {
			if (stopped) return;
			if (timerRef.current) clearTimeout(timerRef.current);
			const jitter = Math.round(delayMs * (0.85 + Math.random() * 0.3));
			timerRef.current = setTimeout(() => {
				void publishPresence().finally(() => schedule(nextHeartbeatMs()));
			}, jitter);
		}

		async function start() {
			await publishPresence();
			schedule(nextHeartbeatMs());
		}

		document.addEventListener("visibilitychange", updateFromVisibility);
		window.addEventListener("focus", markActive);
		window.addEventListener("pointerdown", markActive);
		window.addEventListener("keydown", markActive);
		updateFromVisibility();
		void start();

		return () => {
			stopped = true;
			if (timerRef.current) clearTimeout(timerRef.current);
			if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
			document.removeEventListener("visibilitychange", updateFromVisibility);
			window.removeEventListener("focus", markActive);
			window.removeEventListener("pointerdown", markActive);
			window.removeEventListener("keydown", markActive);
			const lease = leaseRef.current;
			const token = tokenRef.current;
			if (lease && token) {
				void fetch(`${SERVER}/api/presence/sessions/${encodeURIComponent(lease.sessionId)}`, {
					method: "DELETE",
					credentials: "include",
					headers: { "x-presence-token": token },
				}).catch(() => {});
			}
			leaseRef.current = null;
			tokenRef.current = null;
		};
	}, [nextHeartbeatMs, publishPresence]);

	const contextValue = useMemo(() => ({ setContextChatId }), []);
	return <PresenceContext.Provider value={contextValue}>{children}</PresenceContext.Provider>;
}

export function usePresenceContextChat(chatId: string | null | undefined, enabled: boolean) {
	const context = useContext(PresenceContext);
	useEffect(() => {
		if (!context || !chatId || !enabled) return;
		context.setContextChatId(chatId);
		return () => context.setContextChatId(null);
	}, [context, chatId, enabled]);
}

export function usePresenceSnapshots(userIds: string[], chatId: string | null | undefined, enabled = true) {
	const queryClient = useQueryClient();
	const userIdsKey = Array.from(new Set(userIds.filter(Boolean)))
		.sort()
		.join("\0");
	const sortedUserIds = useMemo(() => (userIdsKey ? userIdsKey.split("\0") : []), [userIdsKey]);
	const key = useMemo(() => queryKeys.presence.snapshots(sortedUserIds, chatId ?? null), [chatId, sortedUserIds]);

	const query = useQuery<PresenceSnapshotResponse>({
		queryKey: key,
		queryFn: async () => {
			const res = await fetch(`${SERVER}/api/presence/query`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ userIds: sortedUserIds, chatId: chatId ?? undefined }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new PresenceQueryError((err as { error?: string }).error ?? "Failed to load presence", res.status);
			}
			return res.json() as Promise<PresenceSnapshotResponse>;
		},
		enabled: enabled && sortedUserIds.length > 0,
		retry: (failureCount, error) =>
			!(error instanceof PresenceQueryError && error.status === 403) && failureCount < 3,
		staleTime: RECONCILE_MS,
		refetchInterval: (activeQuery) =>
			activeQuery.state.error instanceof PresenceQueryError && activeQuery.state.error.status === 403
				? false
				: RECONCILE_MS,
	});

	useEffect(() => {
		if (!enabled || !query.isSuccess || sortedUserIds.length === 0 || typeof EventSource === "undefined") return;
		const params = new URLSearchParams();
		params.set("userIds", sortedUserIds.join(","));
		if (chatId) params.set("chatId", chatId);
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
	}, [chatId, enabled, key, query.isSuccess, queryClient, sortedUserIds]);

	return query;
}

export function mergePresenceDelta(
	current: PresenceSnapshotResponse | undefined,
	delta: PresenceSnapshotResponse,
): PresenceSnapshotResponse {
	if (!current || !delta.available) return delta;
	const changed = new Map(delta.snapshots.map((snapshot) => [snapshot.userId, snapshot]));
	const snapshots = current.snapshots.map((snapshot) => changed.get(snapshot.userId) ?? snapshot);
	for (const snapshot of delta.snapshots) {
		if (!current.snapshots.some((currentSnapshot) => currentSnapshot.userId === snapshot.userId)) {
			snapshots.push(snapshot);
		}
	}
	return { ...current, ...delta, snapshots };
}

export function snapshotsToChatParticipants(
	snapshots: PresenceSnapshot[] | undefined,
): ChatPresenceParticipant[] | undefined {
	return snapshots?.map((snapshot) => ({
		userId: snapshot.userId,
		status: snapshot.status,
		state: snapshot.state,
		kind: snapshot.kind,
		chatStatus: snapshot.chatStatus,
		lastSeenAt: null,
	}));
}
