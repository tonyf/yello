import { logger, serializeError } from "@server/infra/logger";
import type { DiscoveryEvent } from "@server/protocol/chat-discovery";
import { addDiscoveryListener, type DiscoveryInvalidation } from "./fanout";

/** Bounded advisory input. The consumer owns transport writes and connection lifetime. */
export async function* discoveryEvents(
	profileId: string,
	authorized: (ids: string[]) => Promise<Set<string>>,
	signal: AbortSignal,
): AsyncGenerator<DiscoveryEvent, void> {
	if (signal.aborted) return;

	const dirty = new Set<string>();
	let resync = false;
	let changed = false;
	let stopped = false;
	let cancelStartup: (() => void) | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: ((events: DiscoveryEvent[]) => void) | undefined;

	async function flush() {
		let events: DiscoveryEvent[] = [];

		if (resync) events.push({ type: "resync" });

		if (changed) events.push({ type: "chats_changed" });
		resync = false;
		changed = false;
		const ids = [...dirty];
		dirty.clear();

		try {
			for (const chatId of ids.length ? await authorized(ids) : []) events.push({ type: "chat_activity", chatId });
		} catch (error) {
			if (!stopped) logger.warn("chat discovery authorization failed", { profileId, ...serializeError(error) });
			events = [{ type: "resync" }];
		}

		timer = undefined;
		const resolve = pending;
		pending = undefined;
		resolve?.(events);
	}

	function schedule() {
		// No timer while idle, writing a batch, or authorizing another batch.
		if (pending && timer === undefined && (dirty.size || changed || resync)) {
			timer = setTimeout(() => void flush(), 100);
		}
	}

	function invalidate(event: DiscoveryInvalidation) {
		if (event.profileId !== profileId || stopped || resync) return;

		if (!event.chatId) changed = true;
		else if (dirty.has(event.chatId) || dirty.size < 200) dirty.add(event.chatId);
		else {
			dirty.clear();
			resync = true;
		}

		schedule();
	}

	const { remove, ready } = addDiscoveryListener(invalidate);

	function stop() {
		if (stopped) return;
		stopped = true;
		remove();
		cancelStartup?.();
		clearTimeout(timer);
		dirty.clear();
		// Release the consumer even if the database authorization has not settled.
		pending?.([]);
		pending = undefined;
	}

	signal.addEventListener("abort", stop, { once: true });

	try {
		await Promise.race([
			ready,
			new Promise<void>((resolve) => {
				cancelStartup = resolve;
			}),
		]);
		cancelStartup = undefined;

		if (stopped) return;
		yield { type: "ready" };

		while (!stopped) {
			const events = await new Promise<DiscoveryEvent[]>((resolve) => {
				pending = resolve;
				schedule();
			});

			for (const event of events) {
				if (stopped) return;
				yield event;
			}
		}
	} finally {
		stop();
		signal.removeEventListener("abort", stop);
	}
}
