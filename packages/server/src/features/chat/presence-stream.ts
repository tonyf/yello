import {
	addPresenceInvalidationListener,
	decrementPresenceActiveStreams,
	incrementPresenceActiveStreams,
	queryPresenceSnapshots,
} from "@server/features/chat/presence";

const SSE_RECONCILE_MS = 60_000;
const SSE_KEEPALIVE_MS = 25_000;
const SSE_INVALIDATION_BATCH_MS = 100;
const MAX_SSE_STREAMS_PER_USER = 10;
const activeEventStreamsByUser = new Map<string, number>();

export function createPresenceEventStream(input: {
	userIds: string[];
	chatId: string | null;
	signal: AbortSignal;
	releaseStream: () => void;
	reauthorize: () => Promise<boolean>;
}) {
	const encoder = new TextEncoder();
	const watched = new Set(input.userIds);
	let cleanup: (() => void) | null = null;
	let keepalive: ReturnType<typeof setInterval> | null = null;
	let reconcile: ReturnType<typeof setInterval> | null = null;
	let invalidationBatch: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;
	let lastAvailable: boolean | null = null;
	let pendingSnapshotEvent: string | null = null;
	let pendingSnapshotUserIds = new Set<string>();
	const dirtyUserIds = new Set<string>();
	let snapshotTask: Promise<void> | null = null;
	let closeStream = () => {};
	let authorizationRevision = 0;
	let streamReleased = false;
	const releaseStream = () => {
		if (streamReleased) return;
		streamReleased = true;
		input.releaseStream();
	};

	return new ReadableStream<Uint8Array>({
		start(controller) {
			incrementPresenceActiveStreams();

			const write = (chunk: string) => {
				if (!stopped) controller.enqueue(encoder.encode(chunk));
			};
			const sendEvent = (event: string, data: unknown) => {
				write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			};
			const sendSnapshot = async (event: string, userIds: string[]) => {
				while (!stopped) {
					const checkedRevision = authorizationRevision;
					if (!(await input.reauthorize())) {
						sendEvent("presence-revoked", {
							userIds: input.userIds,
							chatId: input.chatId,
						});
						closeStream();
						return;
					}
					let snapshot = await queryPresenceSnapshots({ userIds, chatId: input.chatId });
					if (!snapshot.available && userIds.length < input.userIds.length) {
						snapshot = {
							...snapshot,
							snapshots: input.userIds.map((userId) => ({
								userId,
								status: "unknown",
								state: null,
								kind: null,
								...(input.chatId ? { chatStatus: "unknown" as const } : {}),
							})),
						};
					} else if (lastAvailable === false && snapshot.available && userIds.length < input.userIds.length) {
						// A partial invalidation detected recovery. Refresh the full subscription once so
						// users marked unknown during the outage do not remain stale until reconciliation.
						snapshot = await queryPresenceSnapshots({ userIds: input.userIds, chatId: input.chatId });
					}
					// Contact removal dispatches this marker synchronously. If it landed
					// during either async read, discard the snapshot and reauthorize it
					// against the new relationship state before emitting any peer data.
					if (checkedRevision !== authorizationRevision) continue;
					if (lastAvailable !== null && lastAvailable !== snapshot.available) {
						sendEvent(snapshot.available ? "presence-recovered" : "presence-degraded", {
							available: snapshot.available,
							asOf: snapshot.asOf,
						});
					}
					lastAvailable = snapshot.available;
					sendEvent(event, snapshot);
					return;
				}
			};
			const queueSnapshot = (event: string, userIds: string[]) => {
				if (stopped) return;
				if (!pendingSnapshotEvent) {
					pendingSnapshotEvent = event;
					pendingSnapshotUserIds = new Set(userIds);
				} else if (pendingSnapshotEvent === "presence" && event === "presence") {
					for (const userId of userIds) pendingSnapshotUserIds.add(userId);
				} else if (event !== "presence") {
					pendingSnapshotEvent = event;
					pendingSnapshotUserIds = new Set(input.userIds);
				}
				if (snapshotTask) return;
				snapshotTask = (async () => {
					while (!stopped && pendingSnapshotEvent) {
						const nextEvent = pendingSnapshotEvent;
						const nextUserIds = [...pendingSnapshotUserIds];
						pendingSnapshotEvent = null;
						pendingSnapshotUserIds.clear();
						try {
							await sendSnapshot(nextEvent, nextUserIds);
						} catch (error) {
							sendEvent("presence-degraded", {
								available: false,
								error: error instanceof Error ? error.message : "unknown",
							});
						}
					}
				})().finally(() => {
					snapshotTask = null;
					if (!stopped && pendingSnapshotEvent) {
						queueSnapshot(pendingSnapshotEvent, [...pendingSnapshotUserIds]);
					}
				});
			};
			closeStream = () => {
				if (stopped) return;
				stopped = true;
				cleanup?.();
				if (keepalive) clearInterval(keepalive);
				if (reconcile) clearInterval(reconcile);
				if (invalidationBatch) clearTimeout(invalidationBatch);
				decrementPresenceActiveStreams();
				releaseStream();
				controller.close();
			};

			cleanup = addPresenceInvalidationListener((event) => {
				if (!watched.has(event.userId)) return;
				if (event.authorizationChanged) authorizationRevision += 1;
				dirtyUserIds.add(event.userId);
				if (invalidationBatch) return;
				invalidationBatch = setTimeout(() => {
					invalidationBatch = null;
					const userIds = [...dirtyUserIds];
					dirtyUserIds.clear();
					queueSnapshot("presence", userIds);
				}, SSE_INVALIDATION_BATCH_MS);
			});
			keepalive = setInterval(() => write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
			reconcile = setInterval(() => queueSnapshot("presence-reconcile", input.userIds), SSE_RECONCILE_MS);
			input.signal.addEventListener("abort", closeStream, { once: true });
			queueSnapshot("presence-initial", input.userIds);
		},
		cancel() {
			if (cleanup) cleanup();
			if (keepalive) clearInterval(keepalive);
			if (reconcile) clearInterval(reconcile);
			if (invalidationBatch) clearTimeout(invalidationBatch);
			if (!stopped) {
				stopped = true;
				decrementPresenceActiveStreams();
			}
			releaseStream();
		},
	});
}

export function reservePresenceEventStream(userId: string) {
	const current = activeEventStreamsByUser.get(userId) ?? 0;
	if (current >= MAX_SSE_STREAMS_PER_USER) return null;
	activeEventStreamsByUser.set(userId, current + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const remaining = Math.max(0, (activeEventStreamsByUser.get(userId) ?? 1) - 1);
		if (remaining === 0) activeEventStreamsByUser.delete(userId);
		else activeEventStreamsByUser.set(userId, remaining);
	};
}
