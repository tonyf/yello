import type { DiscoveryEvent } from "@server/protocol/chat-discovery";
import { addDiscoveryListener, type DiscoveryInvalidation } from "./fanout";

/** Bounded advisory input; a slow reader gets a resync, never an unbounded hint queue. */
export class DiscoveryStream {
	private readonly dirty = new Set<string>();
	private resync = false;
	private changed = false;
	private stopped = false;
	private flushing = false;
	private controller?: ReadableStreamDefaultController<Uint8Array>;
	private remove?: () => void;
	private removeAbort?: () => void;
	private interval?: ReturnType<typeof setInterval>;
	private expiry?: ReturnType<typeof setTimeout>;
	private readonly encoder = new TextEncoder();
	constructor(
		private readonly profileId: string,
		private readonly authorized: (ids: string[]) => Promise<Set<string>>,
	) {}

	open(signal: AbortSignal) {
		return new ReadableStream<Uint8Array>({
			start: (controller) => {
				this.controller = controller;
				this.remove = addDiscoveryListener((event) => this.invalidate(event));
				this.emit({ type: "ready" });
				this.interval = setInterval(() => {
					void this.flush();
				}, 100);
				this.expiry = setTimeout(() => this.close(), 60000);
				const aborted = () => this.close();
				signal.addEventListener("abort", aborted, { once: true });
				this.removeAbort = () => signal.removeEventListener("abort", aborted);

				if (signal.aborted) this.close();
			},
			cancel: () => this.close(true),
		});
	}

	private invalidate(event: DiscoveryInvalidation) {
		if (event.profileId !== this.profileId || this.stopped) return;

		if (!event.chatId) this.changed = true;
		else if (this.dirty.size < 200) this.dirty.add(event.chatId);
		else {
			this.dirty.clear();
			this.resync = true;
		}
	}

	private emit(event: DiscoveryEvent) {
		if (this.stopped) return;

		if ((this.controller?.desiredSize ?? 0) <= 0) {
			this.resync = true;

			return;
		}

		this.controller?.enqueue(this.encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
	}

	private async flush() {
		if (this.stopped || this.flushing || (this.controller?.desiredSize ?? 0) <= 0) return;
		this.flushing = true;

		try {
			if (this.resync) {
				this.resync = false;
				this.dirty.clear();
				this.emit({ type: "resync" });
			}

			if (this.changed) {
				this.changed = false;
				this.emit({ type: "chats_changed" });
			}

			const ids = [...this.dirty];

			this.dirty.clear();

			for (const chatId of ids.length ? await this.authorized(ids) : [])
				this.emit({ type: "chat_activity", chatId });
		} catch {
			this.resync = true;
		} finally {
			this.flushing = false;
		}
	}

	private close(cancelled = false) {
		if (this.stopped) return;
		this.stopped = true;
		this.remove?.();
		this.removeAbort?.();
		clearInterval(this.interval);
		clearTimeout(this.expiry);

		if (!cancelled) this.controller?.close();
	}
}
