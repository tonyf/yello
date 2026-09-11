import { addDiscoveryListener, type DiscoveryInvalidation } from "@server/features/chat-discovery/fanout";

export type ViewerActivityBatch = { type: "ready" | "changes"; changes: DiscoveryInvalidation[]; resync: boolean };

/** One bounded queue per viewer, shared across all their chat rows. */
export async function* viewerActivityEvents(
	profileIds: Set<string>,
	signal: AbortSignal,
): AsyncGenerator<ViewerActivityBatch, void> {
	if (signal.aborted) return;
	const dirty = new Map<string, DiscoveryInvalidation>();
	let resync = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: (() => void) | undefined;
	let cancelStartup: (() => void) | undefined;
	let stopped = false;

	const wake = () => {
		clearTimeout(timer);
		pending?.();
		pending = undefined;
	};

	const { ready, remove } = addDiscoveryListener((event) => {
		if (!profileIds.has(event.profileId) || resync) return;
		const first = dirty.size === 0;

		const key = `${event.profileId}:${event.chatId ?? "membership"}`;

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
		cancelStartup?.();
		dirty.clear();
		wake();
	};

	signal.addEventListener("abort", stop, { once: true });

	try {
		await Promise.race([
			ready,
			new Promise<void>((resolve) => {
				cancelStartup = resolve;
			}),
		]);
		cancelStartup = undefined;

		if (signal.aborted) return;
		yield { type: "ready" as const, changes: [], resync: false };

		while (!signal.aborted) {
			await new Promise<void>((resolve) => {
				pending = resolve;
				timer = setTimeout(wake, dirty.size || resync ? 100 : 25_000);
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
