import { addDiscoveryListener, type DiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { abortable } from "@server/infra/abort";

export type DiscoveryBatch = { type: "ready" | "changes"; changes: DiscoveryInvalidation[]; resync: boolean };

/** Bounded, coalesced discovery hints. Authorization belongs to the consumer. */
export async function* discoveryBatches(
	accept: (event: DiscoveryInvalidation) => boolean,
	signal: AbortSignal,
	heartbeatMs?: number,
): AsyncGenerator<DiscoveryBatch, void> {
	if (signal.aborted) return;
	const dirty = new Map<string, DiscoveryInvalidation>();
	let resync = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: (() => void) | undefined;
	let stopped = false;

	const wake = () => {
		clearTimeout(timer);
		pending?.();
		pending = undefined;
	};

	const { ready, remove } = addDiscoveryListener((event) => {
		if (!accept(event) || resync) return;
		const first = dirty.size === 0;

		const key = `${event.profileId}:${event.chatId ?? (event.inbox ? "inbox" : "membership")}`;

		if (dirty.has(key) || dirty.size < 200) dirty.set(key, event);
		else {
			dirty.clear();
			resync = true;
		}

		if (first && pending) {
			clearTimeout(timer);
			timer = setTimeout(wake, 100);
		}
	});

	const stop = () => {
		if (stopped) return;
		stopped = true;
		remove();
		dirty.clear();
		wake();
	};

	signal.addEventListener("abort", stop, { once: true });

	try {
		await abortable<void | number>(ready, signal).catch((error) => {
			if (!signal.aborted) throw error;
		});

		if (signal.aborted) return;
		yield { type: "ready" as const, changes: [], resync: false };

		while (!signal.aborted) {
			await new Promise<void>((resolve) => {
				pending = resolve;

				if (dirty.size || resync) timer = setTimeout(wake, 100);
				else if (heartbeatMs) timer = setTimeout(wake, heartbeatMs);
			});

			if (signal.aborted) return;
			const changes = [...dirty.values()];
			const overflow = resync;
			dirty.clear();
			resync = false;
			yield { type: "changes" as const, changes, resync: overflow };
		}
	} finally {
		stop();
		signal.removeEventListener("abort", stop);
	}
}
