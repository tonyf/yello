import { DeliveryFailure, failureDisposition, retryDelay } from "./errors";
import type { ReceiverStore } from "./store";
import type { DeliveryClient, NativeAdapter, Pending } from "./types";

/** One dispatcher per native endpoint. Transport adapters never own checkpoints. */
export class ReceiverEngine {
	private attempts = 0;
	constructor(
		private readonly store: ReceiverStore,
		private readonly receiverId: string,
		private readonly owner: string,
		private readonly client: DeliveryClient,
		private readonly adapter: NativeAdapter,
		private readonly now = Date.now,
		private readonly random = Math.random,
	) {}

	async tick(): Promise<number> {
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		const state = this.store.get(this.receiverId);
		if ((state.status.retryAt ?? 0) > this.now()) return Math.min(1000, (state.status.retryAt ?? 0) - this.now());
		try {
			if (!state.initialDone || state.scanAfter || this.now() - state.scanAt >= 30_000) {
				const page = await this.client.discover(state.scanAfter);
				if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
				this.store.discover(this.receiverId, page, this.now());
			}
			const pending = this.store.pending(this.receiverId);
			const delay = pending ? await this.deliver(pending) : await this.collect();
			this.attempts = 0;
			return delay;
		} catch (error) {
			return this.failed(error);
		}
	}

	private async collect() {
		const state = this.store.get(this.receiverId);
		if (!state.initialDone) return 0;
		const sources = this.store.dueSources(this.receiverId, this.now());
		if (!sources.length) {
			this.store.status(this.receiverId, { state: "listening" });
			return 500;
		}
		const batches = await this.client.poll(sources);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		this.store.enqueue(this.receiverId, batches, this.now());
		this.store.status(this.receiverId, { state: this.store.pending(this.receiverId) ? "queued" : "listening" });
		return 100;
	}

	private async deliver(pending: Pending) {
		if (pending.phase !== "prepared") return this.recover(pending);
		if (!(await this.adapter.ready())) {
			this.store.status(this.receiverId, { state: "waiting_for_session" });
			return 1000;
		}
		await this.client.check();
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		this.store.transition(this.receiverId, pending.id, "submitting");
		try {
			const receipt = await this.adapter.submit(pending);
			this.store.transition(this.receiverId, pending.id, "accepted", receipt);
			this.store.status(this.receiverId, { state: "awaiting_acknowledgement" });
			return 100;
		} catch (error) {
			if (error instanceof DeliveryFailure && error.disposition === "retry") {
				this.store.transition(this.receiverId, pending.id, "prepared");
				throw error;
			}
			if (error instanceof DeliveryFailure) throw error;
			throw new DeliveryFailure(
				"Native submission was interrupted after it may have been accepted. Recovery will inspect the existing session.",
				"delivery_outcome_unknown",
				"uncertain",
			);
		}
	}

	private async recover(pending: Pending) {
		// Claude may reoffer a notification while recovering this batch.
		await this.client.check();
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		const recovery = await this.adapter.reconcile(pending);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		if (recovery.status === "acknowledged") {
			this.store.acknowledge(this.receiverId, pending.id, this.now());
			this.store.status(this.receiverId, { state: "listening" });
			return 0;
		}
		if (recovery.status === "accepted") {
			this.store.transition(this.receiverId, pending.id, "accepted", recovery.receipt);
			this.store.status(this.receiverId, { state: "awaiting_acknowledgement" });
			return 1000;
		}
		if (recovery.status === "absent" && pending.phase === "submitting") {
			this.store.transition(this.receiverId, pending.id, "prepared");
			return 0;
		}
		throw new DeliveryFailure(
			"Native acceptance could not be established. Inspect the native session and resolve this batch explicitly if recovery remains uncertain.",
			"delivery_outcome_unknown",
			"uncertain",
		);
	}

	private failed(error: unknown) {
		const disposition = failureDisposition(error);
		const message = error instanceof Error ? error.message : String(error);
		const code = error instanceof DeliveryFailure ? error.code : "delivery_failed";
		if (disposition === "stop") {
			this.store.disable(this.receiverId, { state: "needs_attention", code, message });
			return 1000;
		}
		const delay =
			disposition === "uncertain"
				? 30_000
				: retryDelay(this.attempts++, error instanceof DeliveryFailure ? error.retryAfterMs : 0, this.random);
		this.store.status(this.receiverId, {
			state: disposition === "uncertain" ? "needs_attention" : "retrying",
			code,
			message,
			retryAt: this.now() + delay,
		});
		return Math.min(1000, delay);
	}
}

export async function runReceiver(engine: ReceiverEngine, enabled: () => boolean, signal: AbortSignal) {
	while (!signal.aborted && enabled()) {
		const delay = await engine.tick();
		if (delay > 0)
			await new Promise<void>((resolve) => {
				const finish = () => {
					clearTimeout(timer);
					signal.removeEventListener("abort", finish);
					resolve();
				};
				const timer = setTimeout(finish, Math.min(delay, 1000));
				signal.addEventListener("abort", finish, { once: true });
				if (signal.aborted) finish();
			});
	}
}
