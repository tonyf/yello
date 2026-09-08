import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { DeliveryFailure, failureDisposition, retryDelay } from "./errors";
import type { ReceiverStore } from "./store";
import type { DeliveryClient, NativeAdapter, Pending } from "./types";

/** One dispatcher per native endpoint. Transport adapters never own checkpoints. */
export class ReceiverEngine {
	private attempts = 0;
	private stream?: AsyncGenerator<DeliveryStreamEvent>;
	private nextEvent?: Promise<{ event: IteratorResult<DeliveryStreamEvent> } | { error: unknown }>;
	close() {
		this.client.close();
		void this.stream?.return(undefined).catch(() => {});
		this.stream = undefined;
		this.nextEvent = undefined;
	}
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
			if (!state.initialDone) {
				const delay = await this.collect();
				if (!this.store.get(this.receiverId).initialDone) return delay;
			}
			if (state.receiver.assignment && !(await this.connect())) return 1000;
			const pending = this.store.pending(this.receiverId);
			const delay = pending ? await this.deliver(pending) : await this.collect();
			this.attempts = 0;
			return delay;
		} catch (error) {
			return this.failed(error);
		}
	}

	private async connect() {
		if (!this.store.get(this.receiverId).initialDone) return true;
		const previous = this.store.connection(this.receiverId);
		if (!previous?.active) await this.client.check();
		await this.adapter.ready(5000);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return false;
		const generation = this.adapter.connectionGeneration;
		if (!generation) {
			this.store.disconnect(this.receiverId);
			this.store.status(this.receiverId, { state: "connecting" });
			return false;
		}
		if (previous?.active && previous.generation !== generation) await this.client.check();
		this.store.connected(this.receiverId, generation, this.now());
		this.store.ensureProbe(this.receiverId, this.now());
		return true;
	}

	private async collect() {
		this.stream ??= this.client.subscribe(this.store.subscriptionRequest(this.receiverId));
		this.nextEvent ??= this.stream.next().then(
			(event) => ({ event }),
			(error: unknown) => ({ error }),
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const result = await Promise.race([
			this.nextEvent,
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), 100);
			}),
		]);
		clearTimeout(timer);
		if (!result) return 100;
		this.nextEvent = undefined;
		if ("error" in result) throw result.error;
		if (result.event.done) throw new DeliveryFailure("Delivery stream ended", "delivery_disconnected", "retry");
		if (!this.store.recordStreamEvent(this.receiverId, this.owner, result.event.value, this.now())) {
			this.close();
			return 1000;
		}
		return 0;
	}

	private async deliver(pending: Pending) {
		if (pending.phase !== "prepared") return this.recover(pending);
		if (!(await this.adapter.ready())) {
			this.store.status(this.receiverId, { state: "waiting_for_session" });
			return 1000;
		}
		await this.client.check();
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		if (!this.store.transition(this.receiverId, pending.id, "submitting", undefined, this.now(), this.owner))
			return 0;
		try {
			const receipt = await this.adapter.submit(pending);
			if (!this.store.transition(this.receiverId, pending.id, "accepted", receipt, this.now(), this.owner)) return 0;
			this.store.status(this.receiverId, {
				state: pending.kind === "probe" ? "verifying" : "awaiting_acknowledgement",
			});
			return 100;
		} catch (error) {
			if (this.store.pending(this.receiverId)?.id !== pending.id) return 0;
			if (error instanceof DeliveryFailure && error.disposition === "retry") {
				this.store.transition(this.receiverId, pending.id, "prepared", undefined, this.now(), this.owner);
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
		const recovery = await this.adapter.reconcile(pending).catch((error: unknown) => {
			if (this.store.pending(this.receiverId)?.id !== pending.id) return { status: "acknowledged" as const };
			throw error;
		});
		if (this.store.pending(this.receiverId)?.id !== pending.id) return 0;
		if (!this.store.assertWorker(this.receiverId, this.owner)) return 1000;
		if (recovery.status === "acknowledged") {
			this.store.acknowledge(this.receiverId, pending.id, this.now());
			this.store.status(this.receiverId, { state: "listening" });
			return 0;
		}
		if (recovery.status === "accepted") {
			if (!this.store.transition(this.receiverId, pending.id, "accepted", recovery.receipt, this.now(), this.owner))
				return 0;
			return this.waitForReceipt(pending);
		}
		if (recovery.status === "absent" && pending.phase === "submitting") {
			this.store.transition(this.receiverId, pending.id, "prepared", undefined, this.now(), this.owner);
			return 0;
		}
		throw new DeliveryFailure(
			"Native acceptance could not be established. Inspect the native session and resolve this batch explicitly if recovery remains uncertain.",
			"delivery_outcome_unknown",
			"uncertain",
		);
	}

	private waitForReceipt(pending: Pending) {
		const current = this.store.pending(this.receiverId);
		if (!current || current.id !== pending.id) return 0;
		if (current.submittedAt === undefined)
			throw new DeliveryFailure("Submitted event has no timestamp", "receiver_state_invalid", "stop");
		this.store.status(
			this.receiverId,
			this.now() - current.submittedAt > 120_000
				? {
						state: "needs_attention",
						code: "receipt_overdue",
						message:
							"Native receipt is overdue. Inspect the event and acknowledge it, or resolve the pending delivery before switching identities.",
					}
				: { state: pending.kind === "probe" ? "verifying" : "awaiting_acknowledgement" },
		);
		return 1000;
	}

	private failed(error: unknown) {
		this.close();
		if (!this.store.ownsWorker(this.receiverId, this.owner)) return 1000;
		const disposition = failureDisposition(error);
		const message = error instanceof Error ? error.message : String(error);
		const code = error instanceof DeliveryFailure ? error.code : "delivery_failed";
		if (disposition !== "uncertain" && !["delivery_reconnect", "delivery_disconnected"].includes(code))
			this.store.disconnect(this.receiverId);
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
	try {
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
	} finally {
		engine.close();
	}
}
