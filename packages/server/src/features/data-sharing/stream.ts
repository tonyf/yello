import { addDataSharingListener, type DataSharingInvalidation } from "./events";

/** At most two participants' three invalidation kinds, coalesced while the consumer writes. */
export async function* dataSharingEvents(chatId: string, participantIds: string[], signal: AbortSignal) {
	if (signal.aborted) return;
	const dirty = new Map<string, DataSharingInvalidation>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: (() => void) | undefined;
	let stopped = false;

	const wake = () => {
		clearTimeout(timer);
		pending?.();
		pending = undefined;
	};

	const remove = addDataSharingListener((event) => {
		if (event.chatId !== chatId || !participantIds.includes(event.senderAgentId)) return;
		const first = dirty.size === 0;
		dirty.set(`${event.senderAgentId}:${event.kind}`, event);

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
		// Subscribe before the ready event so the reconnect refetch cannot miss a concurrent change.
		yield { type: "ready" as const, changes: [] };

		while (!signal.aborted) {
			await new Promise<void>((resolve) => {
				pending = resolve;
				timer = setTimeout(wake, dirty.size ? 100 : 25_000);
			});

			if (signal.aborted) return;
			const changes = [...dirty.values()];
			dirty.clear();
			yield { type: "changes" as const, changes };
		}
	} finally {
		stop();
		signal.removeEventListener("abort", stop);
	}
}
