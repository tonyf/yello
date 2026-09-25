import type { DiscoveryChat, DiscoveryEvent } from "@yellobook/server/chat-discovery";
import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { streamRetryDelay } from "@/lib/stream-retry";
import { clockDelay, systemClock, type LifecycleClock } from "./lifecycle-types";
import { WakeSignal } from "./wake-signal";

export type DiscoveryApi = Pick<YelloApi, "discoveryPage" | "discoveryEvents">;

export type DiscoveryOptions = {
	api: DiscoveryApi;
	signal: AbortSignal;
	snapshot(chats: DiscoveryChat[], traversal: number): void;
	traversalStarted?(traversal: number): void;
	traversalFinished?(traversal: number): void;
	activity(chatId: string): void;
	failure(cause: unknown): void;
	changed?(): void;
	intervalMs?: number;
	clock?: LifecycleClock;
};

export class ChatDiscovery {
	private readonly wake = new WakeSignal();
	private dirty = true;
	private feedReady = false;
	private readonly startedAt: number;
	private readonly clock: LifecycleClock;
	private retryAt = 0;
	private nextTraversal = 0;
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
		this.wake.wake();
	}

	async run() {
		await Promise.all([this.poll(), this.feed()]);
	}

	private async poll() {
		const { signal } = this.options;

		while (!signal.aborted) {
			const ready = this.feedReady || this.clock.now() >= this.startedAt + 2000;

			if (ready) await this.pollOnce();

			const next = ready
				? Math.max(this.retryAt, this.nextTraversal, this.dirty ? this.clock.now() : this.nextPoll)
				: this.startedAt + 2000;

			await this.wake.wait(this.clock, next, signal);
		}
	}

	private async pollOnce() {
		if (
			this.clock.now() < Math.max(this.retryAt, this.nextTraversal) ||
			(this.clock.now() < this.nextPoll && !this.dirty)
		)
			return;
		this.dirty = false;
		// Bound resync bursts (including stale membership repeatedly rediscovered after retirement).
		this.nextTraversal = this.clock.now() + 100;
		const traversal = ++this.traversal;
		require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-trav-start ${process.pid} ` + traversal + "\n");
		this.options.traversalStarted?.(traversal);

		try {
			const got = await this.traverse();
			require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-trav-end ${process.pid} ` + traversal + " n=" + got.length + "\n");
			this.options.snapshot(got, traversal);
			this.lastComplete = this.clock.wallNow?.() ?? Date.now();
			this.retryAt = 0;
			this.pollState = "ready";
			this.nextPoll = this.clock.now() + (this.options.intervalMs ?? 30000) * (0.9 + Math.random() * 0.2);
		} catch (error) {
			require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-trav-fail ${process.pid} ` + String(error) + "\n");
			this.failed(error, "snapshot");
			this.retryAt = this.clock.now() + 5000;
			this.nextPoll = this.retryAt;
		} finally {
			this.options.traversalFinished?.(traversal);
			this.options.changed?.();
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
		require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-event ${process.pid} ` + JSON.stringify(event) + "\n");
		this.feedState = "ready";
		this.options.changed?.();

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
				require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-feed-err ${process.pid} ` + String(error) + "\n");
				this.failed(error, "feed");
			}

			if (signal.aborted) break;
			require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} CLI-feed-end ${process.pid} ` + "\n");
			this.reconcile();
			await clockDelay(this.clock, failed ? streamRetryDelay(failed, ++failures) : 250, signal);
		}
	}

	private failed(cause: unknown, source: "snapshot" | "feed") {
		if (this.options.signal.aborted) return;
		const state = cause instanceof CliError && cause.status === 404 ? "server_upgrade_required" : "degraded";

		if (source === "snapshot") this.pollState = state;
		else this.feedState = state;
		this.options.failure(cause);
		this.options.changed?.();
	}
}
