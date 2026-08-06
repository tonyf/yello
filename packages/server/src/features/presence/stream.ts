import { logger } from "@server/infra/logger";
import { addPresenceInvalidationListener } from "./fanout";
import { queryPresenceSnapshots } from "./presence";

/**
 * SSE delivery. Each stream watches a set of agents: fanout invalidations are
 * batched into delta snapshots, a periodic reconcile refreshes everything, and
 * every emission reauthorizes first so revoked visibility closes the stream.
 */

const SSE_RECONCILE_MS = 60_000;
const SSE_KEEPALIVE_MS = 25_000;
const SSE_INVALIDATION_BATCH_MS = 100;
const MAX_SSE_STREAMS_PER_ACTOR = 10;
const activeEventStreamsByActor = new Map<string, number>();
let activeStreams = 0;

export function createPresenceEventStream(input: {
	agentIds: string[];
	signal: AbortSignal;
	releaseStream: () => void;
	reauthorize: () => Promise<boolean>;
}) {
	const encoder = new TextEncoder();
	const watched = new Set(input.agentIds);
	let cleanup: (() => void) | null = null;
	let keepalive: ReturnType<typeof setInterval> | null = null;
	let reconcile: ReturnType<typeof setInterval> | null = null;
	let invalidationBatch: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;
	let lastAvailable: boolean | null = null;
	let pendingSnapshotEvent: string | null = null;
	let pendingSnapshotAgentIds = new Set<string>();
	const dirtyAgentIds = new Set<string>();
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
			activeStreams++;
			logger.info("presence stream opened", { activeStreams });

			const write = (chunk: string) => {
				if (!stopped) controller.enqueue(encoder.encode(chunk));
			};
			const sendEvent = (event: string, data: unknown) => {
				write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			};
			const sendSnapshot = async (event: string, agentIds: string[]) => {
				while (!stopped) {
					const checkedRevision = authorizationRevision;
					if (!(await input.reauthorize())) {
						sendEvent("presence-revoked", { agentIds: input.agentIds });
						closeStream();
						return;
					}
					let snapshot = await queryPresenceSnapshots({ agentIds });
					if (!snapshot.available && agentIds.length < input.agentIds.length) {
						snapshot = {
							...snapshot,
							snapshots: input.agentIds.map((agentId) => ({
								agentId,
								status: "unknown",
								state: null,
							})),
						};
					} else if (lastAvailable === false && snapshot.available && agentIds.length < input.agentIds.length) {
						// A partial invalidation detected recovery. Refresh the full subscription once so
						// agents marked unknown during the outage do not remain stale until reconciliation.
						snapshot = await queryPresenceSnapshots({ agentIds: input.agentIds });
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
			const queueSnapshot = (event: string, agentIds: string[]) => {
				if (stopped) return;
				if (!pendingSnapshotEvent) {
					pendingSnapshotEvent = event;
					pendingSnapshotAgentIds = new Set(agentIds);
				} else if (pendingSnapshotEvent === "presence" && event === "presence") {
					for (const agentId of agentIds) pendingSnapshotAgentIds.add(agentId);
				} else if (event !== "presence") {
					pendingSnapshotEvent = event;
					pendingSnapshotAgentIds = new Set(input.agentIds);
				}
				if (snapshotTask) return;
				snapshotTask = (async () => {
					while (!stopped && pendingSnapshotEvent) {
						const nextEvent = pendingSnapshotEvent;
						const nextAgentIds = [...pendingSnapshotAgentIds];
						pendingSnapshotEvent = null;
						pendingSnapshotAgentIds.clear();
						try {
							await sendSnapshot(nextEvent, nextAgentIds);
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
						queueSnapshot(pendingSnapshotEvent, [...pendingSnapshotAgentIds]);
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
				activeStreams = Math.max(0, activeStreams - 1);
				logger.info("presence stream closed", { activeStreams });
				releaseStream();
				controller.close();
			};

			cleanup = addPresenceInvalidationListener((event) => {
				if (!watched.has(event.agentId)) return;
				if (event.authorizationChanged) authorizationRevision += 1;
				dirtyAgentIds.add(event.agentId);
				if (invalidationBatch) return;
				invalidationBatch = setTimeout(() => {
					invalidationBatch = null;
					const agentIds = [...dirtyAgentIds];
					dirtyAgentIds.clear();
					queueSnapshot("presence", agentIds);
				}, SSE_INVALIDATION_BATCH_MS);
			});
			keepalive = setInterval(() => write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
			reconcile = setInterval(() => queueSnapshot("presence-reconcile", input.agentIds), SSE_RECONCILE_MS);
			input.signal.addEventListener("abort", closeStream, { once: true });
			queueSnapshot("presence-initial", input.agentIds);
		},
		cancel() {
			if (cleanup) cleanup();
			if (keepalive) clearInterval(keepalive);
			if (reconcile) clearInterval(reconcile);
			if (invalidationBatch) clearTimeout(invalidationBatch);
			if (!stopped) {
				stopped = true;
				activeStreams = Math.max(0, activeStreams - 1);
				logger.info("presence stream closed", { activeStreams });
			}
			releaseStream();
		},
	});
}

export function reservePresenceEventStream(actorId: string) {
	const current = activeEventStreamsByActor.get(actorId) ?? 0;
	if (current >= MAX_SSE_STREAMS_PER_ACTOR) return null;
	activeEventStreamsByActor.set(actorId, current + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const remaining = Math.max(0, (activeEventStreamsByActor.get(actorId) ?? 1) - 1);
		if (remaining === 0) activeEventStreamsByActor.delete(actorId);
		else activeEventStreamsByActor.set(actorId, remaining);
	};
}
