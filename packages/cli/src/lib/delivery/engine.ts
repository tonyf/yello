import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { MAX_OFFERS, QUEUE_LIMIT, READINESS_MAX_AGE_MS, REOFFER_MS, TICK_BUSY_MS, TICK_IDLE_MS } from "./constants";
import { DeliveryFailure, disposition, failureCode, failureMessage, retryDelay, transportFailure } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import type { DeliveryClient, NativeAdapter, Queued } from "./types";

type Next = { event: IteratorResult<DeliveryStreamEvent> } | { error: unknown };

/**
 * One engine per native endpoint. Each tick does at most one unit of work and returns how long to wait:
 * read one stream event into the journal, keep the push connection healthy, or (re)offer the queue head.
 * Transport adapters never own checkpoints; the store fences every write on worker ownership and assignment.
 */
export class ReceiverEngine {
	private attempts = 0;
	private lastState?: string;
	private routeRevision?: number;
	private stream?: AsyncGenerator<DeliveryStreamEvent>;
	private next?: Promise<Next>;
	constructor(
		private readonly store: ReceiverStore,
		private readonly receiverId: string,
		private readonly owner: string,
		private readonly client: DeliveryClient,
		private readonly adapter: NativeAdapter,
		private readonly now = Date.now,
		private readonly random = Math.random,
	) {}

	/** Steady states are written once; the journal is not a heartbeat log. */
	private setState(state: string) {
		if (this.lastState === state) return;
		this.lastState = state;
		this.store.status(this.receiverId, { state });
	}

	close() {
		this.client.close();
		void this.stream?.return(undefined).catch(() => {});
		this.stream = undefined;
		this.next = undefined;
	}

	async tick(): Promise<number> {
		try {
			if (!this.store.assertWorker(this.receiverId, this.owner)) return TICK_IDLE_MS;
			const retryAt = this.store.get(this.receiverId).status.retryAt ?? 0;
			if (retryAt > this.now()) return Math.min(TICK_IDLE_MS, retryAt - this.now());
			const collected = await this.collect();
			if (!this.store.get(this.receiverId).initialDone) return collected ? 0 : TICK_BUSY_MS;
			if (!(await this.connect())) return TICK_IDLE_MS;
			const head = this.store.head(this.receiverId);
			const delay = head ? await this.offer(head) : collected ? 0 : TICK_BUSY_MS;
			this.attempts = 0;
			return delay;
		} catch (error) {
			return this.failed(error);
		}
	}

	/** Pull at most one stream event; the read is bounded so a quiet stream never blocks native work. */
	private async collect() {
		if (this.store.depth(this.receiverId) >= QUEUE_LIMIT) return false;
		if (!this.stream) {
			this.routeRevision = this.store.get(this.receiverId).routeRevision;
			this.stream = this.client.subscribe(this.store.subscriptionRequest(this.receiverId));
		}
		this.next ??= this.stream.next().then(
			(event) => ({ event }),
			(error: unknown) => ({ error }),
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const result = await Promise.race([
			this.next,
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), TICK_BUSY_MS);
			}),
		]);
		clearTimeout(timer);
		if (!result) return false;
		this.next = undefined;
		if ("error" in result) throw result.error;
		if (result.event.done) throw transportFailure("Delivery stream ended");
		const recorded = this.store.recordStreamEvent(
			this.receiverId,
			this.owner,
			result.event.value,
			this.now(),
			undefined,
			this.routeRevision,
		);
		if (!recorded) {
			this.close();
			return false;
		}
		this.setState("listening");
		return true;
	}

	/** Establish or confirm the push connection. One server handshake per new native connection. */
	private async connect() {
		const previous = this.store.connection(this.receiverId);
		await this.adapter.ready(READINESS_MAX_AGE_MS);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return false;
		const generation = this.adapter.connectionGeneration;
		if (!generation) {
			this.store.disconnect(this.receiverId);
			this.setState("connecting");
			return false;
		}
		if (!previous?.active || previous.generation !== generation) {
			await this.client.check();
			if (!this.store.assertWorker(this.receiverId, this.owner)) return false;
			this.store.connected(this.receiverId, generation, this.now());
		}
		this.store.ensureProbe(this.receiverId, this.now());
		return true;
	}

	private async offer(head: Queued) {
		if (head.phase === "offered") {
			const overdue = this.now() - head.offeredAt >= REOFFER_MS;
			if (!this.adapter.failed(head.offer) && !overdue) {
				this.setState("awaiting_receipt");
				return TICK_IDLE_MS;
			}
			if (overdue && head.offers >= MAX_OFFERS) {
				this.lastState = "needs_attention";
				this.store.status(this.receiverId, {
					state: "needs_attention",
					code: "receipt_overdue",
					message: `The native session has not acknowledged batch ${head.id} after ${head.offers} offers. Acknowledge it, or resolve it after pausing the receiver.`,
				});
				return TICK_IDLE_MS;
			}
			this.store.requeue(this.receiverId, head.id);
			return 0;
		}
		if (!(await this.adapter.ready())) {
			this.setState("waiting_for_session");
			return TICK_IDLE_MS;
		}
		if (!this.store.assertWorker(this.receiverId, this.owner)) return TICK_IDLE_MS;
		const offer = await this.adapter.submit(head);
		if (!this.store.offered(this.receiverId, head.id, offer, this.owner)) return 0;
		this.setState(head.kind === "probe" ? "verifying" : "awaiting_receipt");
		return TICK_BUSY_MS;
	}

	private failed(error: unknown) {
		this.close();
		this.lastState = undefined;
		if (error instanceof DeliveryFailure && error.code === "delivery_unsupported") throw error; // the worker steps aside
		if (!this.store.ownsWorker(this.receiverId, this.owner)) return TICK_IDLE_MS;
		const code = failureCode(error);
		const message = failureMessage(error);
		if (!["delivery_disconnected", "request_timeout", "reply_in_progress", "routes_changed"].includes(code))
			this.store.disconnect(this.receiverId);
		if (disposition(error) === "stop") {
			this.store.disable(this.receiverId, { state: "needs_attention", code, message });
			return TICK_IDLE_MS;
		}
		const delay = retryDelay(this.attempts++, error instanceof DeliveryFailure ? error.retryAfterMs : 0, this.random);
		this.store.status(this.receiverId, { state: "retrying", code, message, retryAt: this.now() + delay });
		return Math.min(TICK_IDLE_MS, delay);
	}
}

/** Drive an engine until the signal aborts or the receiver is disabled. Aborting cancels the current wait. */
export async function runReceiver(engine: ReceiverEngine, enabled: () => boolean, signal: AbortSignal) {
	try {
		while (!signal.aborted && enabled()) {
			const delay = await engine.tick();
			if (delay > 0) await wait(Math.min(delay, TICK_IDLE_MS), signal);
		}
	} finally {
		engine.close();
	}
}

export function wait(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
		if (signal.aborted) finish();
	});
}
