import { addPresenceInvalidationListener } from "./fanout";
import { queryPresenceSnapshots } from "./presence";

const RECONCILE_INTERVAL_MS = 60_000;

const KEEPALIVE_INTERVAL_MS = 25_000;

const INVALIDATION_BATCH_MS = 100;

const encoder = new TextEncoder();

/**
 * Presence SSE delivery.
 *
 * The API route authorizes the requested agents before creating the stream.
 * This module only reacts to invalidations and periodically reconciles from
 * Redis, which remains the source of truth.
 */
export function createPresenceEventStream(input: { agentIds: string[]; signal: AbortSignal }) {
	const watched = new Set(input.agentIds);

	let stop = () => {};

	return new ReadableStream<Uint8Array>({
		start(controller) {
			let stopped = false;
			let lastAvailable: boolean | null = null;

			const dirty = new Set<string>();

			let invalidationTimer: ReturnType<typeof setTimeout> | undefined;
			let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
			let reconcileTimer: ReturnType<typeof setInterval> | undefined;
			let removeListener: (() => void) | undefined;

			/*
			 * Serialize snapshot reads so invalidations and reconciliation
			 * cannot race each other.
			 */
			let refreshChain = Promise.resolve();

			const write = (chunk: string) => {
				if (!stopped) {
					controller.enqueue(encoder.encode(chunk));
				}
			};

			const sendEvent = (
				event: string,
				data:
					| Awaited<ReturnType<typeof queryPresenceSnapshots>>
					| { available: boolean; asOf?: string; error?: string },
			) => {
				write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			};

			const refresh = (event: string, agentIds: string[]) => {
				refreshChain = refreshChain
					.then(async () => {
						if (stopped) {
							return;
						}

						let snapshot = await queryPresenceSnapshots({
							agentIds,
						});

						/*
						 * A failed partial read makes the whole subscription
						 * uncertain.
						 */
						if (!snapshot.available && agentIds.length < input.agentIds.length) {
							snapshot = {
								...snapshot,
								snapshots: input.agentIds.map((agentId) => ({
									agentId,
									status: "unknown",
									state: null,
								})),
							};
						}

						/*
						 * On recovery, refresh the whole subscription once so
						 * previously unknown agents are immediately corrected.
						 */
						if (lastAvailable === false && snapshot.available && agentIds.length < input.agentIds.length) {
							snapshot = await queryPresenceSnapshots({
								agentIds: input.agentIds,
							});
						}

						if (lastAvailable !== null && lastAvailable !== snapshot.available) {
							sendEvent(snapshot.available ? "presence-recovered" : "presence-degraded", {
								available: snapshot.available,
								asOf: snapshot.asOf,
							});
						}

						lastAvailable = snapshot.available;
						sendEvent(event, snapshot);
					})
					.catch((error) => {
						if (!stopped) {
							sendEvent("presence-degraded", {
								available: false,
								error: error instanceof Error ? error.message : "unknown",
							});
						}
					});
			};

			stop = () => {
				if (stopped) {
					return;
				}

				stopped = true;

				removeListener?.();

				if (invalidationTimer) {
					clearTimeout(invalidationTimer);
				}

				if (keepaliveTimer) {
					clearInterval(keepaliveTimer);
				}

				if (reconcileTimer) {
					clearInterval(reconcileTimer);
				}

				controller.close();
			};

			removeListener = addPresenceInvalidationListener((agentId) => {
				if (!watched.has(agentId)) {
					return;
				}

				dirty.add(agentId);

				if (invalidationTimer) {
					return;
				}

				invalidationTimer = setTimeout(() => {
					invalidationTimer = undefined;

					const agentIds = [...dirty];
					dirty.clear();

					refresh("presence", agentIds);
				}, INVALIDATION_BATCH_MS);
			});

			keepaliveTimer = setInterval(() => write(": keepalive\n\n"), KEEPALIVE_INTERVAL_MS);

			reconcileTimer = setInterval(() => refresh("presence-reconcile", input.agentIds), RECONCILE_INTERVAL_MS);

			input.signal.addEventListener("abort", stop, {
				once: true,
			});

			refresh("presence-initial", input.agentIds);
		},

		cancel() {
			stop();
		},
	});
}
