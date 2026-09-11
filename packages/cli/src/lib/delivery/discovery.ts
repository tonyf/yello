import type { DiscoveryChat, DiscoveryEvent } from "@yellobook/server/chat-discovery";
import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { streamRetryDelay } from "@/lib/stream-retry";
import { clockDelay, systemClock, type LifecycleClock } from "./lifecycle-types";

export type DiscoveryApi = Pick<YelloApi, "discoveryPage" | "discoveryEvents">;

export type DiscoveryOptions = {
	api: DiscoveryApi;
	signal: AbortSignal;
	snapshot(chats: DiscoveryChat[], traversal: number): void;
	traversalStarted?(traversal: number): void;
	traversalFinished?(traversal: number): void;
	activity(chatId: string): void;
	failure(error: unknown): void;
	intervalMs?: number;
	clock?: LifecycleClock;
};

export class ChatDiscovery {
	private dirty = true;
	private feedReady = false;
	private readonly startedAt: number;
	private readonly clock: LifecycleClock;
	private retryAt = 0;
	private nextPoll = 0;
	private pollState: "starting" | "ready" | "degraded" | "server_upgrade_required" = "starting";
	private feedState: "starting" | "ready" | "degraded" | "server_upgrade_required" = "starting";
	private lastComplete: number | null = null;
	private traversal = 0;
	constructor(private readonly options: DiscoveryOptions) {
		this.clock = options.clock ?? systemClock;
		this.startedAt = this.clock.now();
	}
	status() {
		const states = [this.pollState, this.feedState];

		const state = states.includes("server_upgrade_required")
			? "server_upgrade_required"
			: states.includes("degraded")
				? "degraded"
				: states.includes("ready")
					? "ready"
					: "starting";

		return { state, lastComplete: this.lastComplete };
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
			if (this.feedReady || this.clock.now() - this.startedAt >= 2000) await this.pollOnce();
			await clockDelay(this.clock, 100, signal);
		}
	}

	private async pollOnce() {
		if (this.clock.now() < this.retryAt || (this.clock.now() < this.nextPoll && !this.dirty)) return;
		this.dirty = false;
		const traversal = ++this.traversal;
		this.options.traversalStarted?.(traversal);

		try {
			this.options.snapshot(await this.traverse(), traversal);
			this.lastComplete = this.clock.wallNow?.() ?? Date.now();
			this.retryAt = 0;
			this.pollState = "ready";
			this.nextPoll = this.clock.now() + (this.options.intervalMs ?? 30000) * (0.9 + Math.random() * 0.2);
		} catch (error) {
			this.failed(error, "snapshot");
			this.retryAt = this.clock.now() + 5000;
			this.nextPoll = this.retryAt;
		} finally {
			this.options.traversalFinished?.(traversal);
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
		this.feedState = "ready";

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
				this.failed(error, "feed");
			}

			if (signal.aborted) break;
			this.reconcile();
			await clockDelay(this.clock, failed ? streamRetryDelay(failed, ++failures) : 250, signal);
		}
	}

	private failed(error: unknown, source: "snapshot" | "feed") {
		if (this.options.signal.aborted) return;
		const state = error instanceof CliError && error.status === 404 ? "server_upgrade_required" : "degraded";

		if (source === "snapshot") this.pollState = state;
		else this.feedState = state;
		this.options.failure(error);
	}
}
