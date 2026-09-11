import { addPresenceInvalidationListener } from "./fanout";
import { queryPresenceSnapshots, type PresenceSnapshotResponse } from "./presence";

const RECONCILE_INTERVAL_MS = 60_000;

const KEEPALIVE_INTERVAL_MS = 25_000;

const INVALIDATION_BATCH_MS = 100;

type PresenceEvent =
	| { event: "presence-initial" | "presence" | "presence-reconcile"; data: PresenceSnapshotResponse }
	| { event: "presence-degraded" | "presence-recovered"; data: { available: boolean; asOf: string } }
	| { event: "keepalive" };

/** Bounded subscription state. The route owns the transport and connection lifetime. */
export async function* presenceEvents(input: {
	agentIds: string[];
	signal: AbortSignal;
	authorized(): Promise<boolean>;
}): AsyncGenerator<PresenceEvent, void> {
	if (input.signal.aborted) return;
	const watched = new Set(input.agentIds);
	const dirty = new Set<string>();
	let dirtyAt = Infinity;
	let nextReconcile = Date.now() + RECONCILE_INTERVAL_MS;
	let nextKeepalive = Date.now() + KEEPALIVE_INTERVAL_MS;
	let initial = true;
	let stopped = false;
	let refreshing = false;
	let lastAvailable: boolean | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: { resolve(events: PresenceEvent[]): void; reject(error: Error): void } | undefined;

	function finish(events: PresenceEvent[]) {
		const consumer = pending;
		pending = undefined;
		consumer?.resolve(events);
	}

	async function refresh(event: "presence-initial" | "presence" | "presence-reconcile", agentIds: string[]) {
		try {
			let snapshot = await queryPresenceSnapshots({ agentIds });

			if (stopped) return;

			// Recovery repairs every previously unknown agent, including unchanged ones.
			if (lastAvailable === false && snapshot.available && agentIds.length < input.agentIds.length) {
				snapshot = await queryPresenceSnapshots({ agentIds: input.agentIds });

				if (stopped) return;
			}

			if (!snapshot.available) {
				snapshot = {
					...snapshot,
					snapshots: input.agentIds.map((agentId) => ({ agentId, status: "unknown", state: null })),
				};
			}

			// Recheck the whole subscription after the read, before publishing any presence data.
			const allowed = await input.authorized();

			if (stopped) return;

			if (!allowed) {
				stop();

				return;
			}

			const events: PresenceEvent[] = [];
			const availabilityEvent = snapshot.available ? "presence-recovered" : "presence-degraded";

			if (lastAvailable !== null && lastAvailable !== snapshot.available) {
				events.push({
					event: availabilityEvent,
					data: { available: snapshot.available, asOf: snapshot.asOf },
				});
			}

			lastAvailable = snapshot.available;
			events.push({ event, data: snapshot });
			finish(events);
		} catch (error) {
			const consumer = pending;
			pending = undefined;
			consumer?.reject(error instanceof Error ? error : new Error("Presence stream failed", { cause: error }));
		} finally {
			refreshing = false;
		}
	}

	function schedule() {
		// No timers or additional reads while fetching a snapshot or awaiting transport demand.
		if (!pending || stopped || refreshing) return;
		clearTimeout(timer);
		timer = undefined;
		const now = Date.now();

		const full = initial || now >= nextReconcile;
		const event = initial ? "presence-initial" : full ? "presence-reconcile" : "presence";

		if (full || now >= dirtyAt) {
			const ids = full ? input.agentIds : [...dirty];
			initial = false;

			if (full) nextReconcile = now + RECONCILE_INTERVAL_MS;
			dirty.clear();
			dirtyAt = Infinity;
			refreshing = true;
			void refresh(event, ids);
		} else if (now >= nextKeepalive) {
			nextKeepalive = now + KEEPALIVE_INTERVAL_MS;
			finish([{ event: "keepalive" }]);
		} else {
			timer = setTimeout(schedule, Math.min(nextReconcile, nextKeepalive, dirtyAt) - now);
		}
	}

	const removeListener = addPresenceInvalidationListener((agentId) => {
		if (stopped || !watched.has(agentId)) return;
		const first = dirty.size === 0;
		dirty.add(agentId);

		if (first) {
			dirtyAt = Date.now() + INVALIDATION_BATCH_MS;
			schedule();
		}
	});

	function stop() {
		if (stopped) return;
		stopped = true;
		removeListener();
		clearTimeout(timer);
		dirty.clear();
		// Release the iterator even if a backing-store or access query has not settled.
		finish([]);
	}

	input.signal.addEventListener("abort", stop, { once: true });

	try {
		while (!stopped) {
			const events = await new Promise<PresenceEvent[]>((resolve, reject) => {
				pending = { resolve, reject };
				schedule();
			});

			for (const event of events) {
				if (stopped) return;
				yield event;
			}
		}
	} finally {
		stop();
		input.signal.removeEventListener("abort", stop);
	}
}
