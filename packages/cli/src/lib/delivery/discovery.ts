import type { DiscoveryChat, DiscoveryEvent } from "@yellobook/server/chat-discovery";
import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import { streamRetryDelay } from "@/lib/stream-retry";

export type DiscoveryApi = Pick<YelloApi, "discoveryPage" | "discoveryEvents">;

export type DiscoveryOptions = {
	api: DiscoveryApi;
	signal: AbortSignal;
	snapshot(chats: DiscoveryChat[]): void;
	activity(chatId: string): void;
	failure(error: unknown): void;
	intervalMs?: number;
};

export class ChatDiscovery {
	private dirty = true;
	private feedReady = false;
	private readonly startedAt = Date.now();
	private nextPoll = 0;
	private state: "starting" | "ready" | "degraded" | "server_upgrade_required" = "starting";
	private lastComplete: number | null = null;
	constructor(private readonly options: DiscoveryOptions) {}
	status() {
		return { state: this.state, lastComplete: this.lastComplete };
	}
	reconcile() {
		this.dirty = true;
	}

	async run() {
		await Promise.all([this.poll(), this.feed()]);
	}

	private async poll() {
		const { signal } = this.options;

		while (!signal.aborted) {
			if (this.feedReady || Date.now() - this.startedAt >= 2000) await this.pollOnce();
			await requestDelay(100, signal).catch(() => {});
		}
	}

	private async pollOnce() {
		if (Date.now() < this.nextPoll && !this.dirty) return;
		this.dirty = false;

		try {
			this.options.snapshot(await this.traverse());
			this.lastComplete = Date.now();
			this.nextPoll = Date.now() + (this.options.intervalMs ?? 30000) * (0.9 + Math.random() * 0.2);
		} catch (error) {
			this.failed(error);
			this.nextPoll = Date.now() + 5000;
		}
	}

	private async traverse() {
		const chats = new Map<string, DiscoveryChat>();
		const cursors = new Set<string>();
		let cursor: string | undefined;

		do {
			this.options.signal.throwIfAborted();
			const page = await this.options.api.discoveryPage(cursor);

			for (const chat of page.data) chats.set(chat.id, chat);
			cursor = page.cursor ?? undefined;

			if (cursor && cursors.has(cursor))
				throw new CliError("Discovery pagination did not advance.", "invalid_discovery_cursor");

			if (cursor) cursors.add(cursor);
		} while (cursor);

		this.options.signal.throwIfAborted();

		return [...chats.values()];
	}

	private event(event: DiscoveryEvent) {
		this.state = "ready";

		if (event.type === "chat_activity") this.options.activity(event.chatId);
		else {
			this.feedReady = true;
			this.reconcile();
		}
	}

	private async feed() {
		const { signal, api } = this.options;
		let failures = 0;

		while (!signal.aborted) {
			let failed: unknown;

			try {
				for await (const event of api.discoveryEvents(AbortSignal.any([signal, AbortSignal.timeout(90000)]))) {
					this.event(event);
					failures = 0;
				}
			} catch (error) {
				failed = error;
				this.failed(error);
			}

			if (signal.aborted) break;
			this.reconcile();
			await requestDelay(failed ? streamRetryDelay(failed, ++failures) : 250, signal).catch(() => {});
		}
	}

	private failed(error: unknown) {
		if (this.options.signal.aborted) return;
		this.state = error instanceof CliError && error.status === 404 ? "server_upgrade_required" : "degraded";
		this.options.failure(error);
	}
}
