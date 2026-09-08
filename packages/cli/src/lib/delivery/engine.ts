import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import {
	AUTH_CHECK_INTERVAL_MS,
	MAX_RETRY_DELAY_MS,
	READINESS_CACHE_MS,
	RECEIPT_OVERDUE_MS,
	WORKER_POLL_MS,
} from "./constants";
import { DeliveryFailure, failureDisposition, retryDelay } from "./errors";
import type { ReceiverStore } from "./store";
import type { DeliveryClient, NativeAdapter, Pending, Receipt } from "./types";

/** One dispatcher per native endpoint. Transport adapters never own checkpoints. */
export class ReceiverEngine {
	private attempts = 0;
	private authorizedAt?: number;
	private stream?: AsyncGenerator<DeliveryStreamEvent>;
	private nextEvent?: Promise<{ event: IteratorResult<DeliveryStreamEvent> } | { error: unknown }>;
	close() {
		this.authorizedAt = undefined;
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
		if (!this.store.assertWorker(this.receiverId, this.owner)) return WORKER_POLL_MS;
		const state = this.store.get(this.receiverId);
		if ((state.status.retryAt ?? 0) > this.now())
			return Math.min(WORKER_POLL_MS, (state.status.retryAt ?? 0) - this.now());
		try {
			if (!state.initialDone) {
				const delay = await this.collect();
				if (!this.store.get(this.receiverId).initialDone) return delay;
			}
			if (!(await this.connect())) return WORKER_POLL_MS;
			const pending = this.store.pending(this.receiverId);
			const delay = pending ? await this.deliver(pending) : await this.collect();
			this.attempts = 0;
			return delay;
		} catch (error) {
			return this.failed(error);
		}
	}

	private async authorize(fresh = false) {
		if (!fresh && this.authorizedAt !== undefined && this.now() - this.authorizedAt < AUTH_CHECK_INTERVAL_MS) return;
		await this.client.check();
		this.authorizedAt = this.now();
	}

	private async connect() {
		if (!this.store.get(this.receiverId).initialDone) return true;
		const previous = this.store.connection(this.receiverId);
		if (!previous?.active) await this.authorize();
		await this.adapter.ready(READINESS_CACHE_MS);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return false;
		const generation = this.adapter.connectionGeneration;
		if (!generation) {
			this.store.disconnect(this.receiverId);
			this.store.status(this.receiverId, { state: "connecting" });
			return false;
		}
		if (!previous?.active || previous.generation !== generation) {
			await this.authorize(true);
			if (!this.store.assertWorker(this.receiverId, this.owner)) return false;
		}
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
			return WORKER_POLL_MS;
		}
		return 0;
	}

	private async deliver(pending: Pending) {
		if (pending.phase !== "prepared") return this.recover(pending);
		if (!(await this.adapter.ready())) {
			await this.authorize();
			this.store.status(this.receiverId, { state: "waiting_for_session" });
			return WORKER_POLL_MS;
		}
		await this.authorize(true);
		if (!this.store.assertWorker(this.receiverId, this.owner)) return WORKER_POLL_MS;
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
			if (error instanceof DeliveryFailure && (error.disposition === "retry" || error.code === "codex_rejected")) {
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
		// Waiting for acknowledgement needs periodic authorization, not a handshake every tick.
		await this.authorize();
		if (!this.store.assertWorker(this.receiverId, this.owner)) return WORKER_POLL_MS;
		const recovery = await this.adapter
			.reconcile(pending, async () => {
				await this.authorize(true);
				return this.store.assertWorker(this.receiverId, this.owner);
			})
			.catch((error: unknown) => {
				if (this.store.pending(this.receiverId)?.id !== pending.id) return { status: "unknown" as const };
				throw error;
			});
		if (this.store.pending(this.receiverId)?.id !== pending.id) return 0;
		if (!this.store.assertWorker(this.receiverId, this.owner)) return WORKER_POLL_MS;
		if (recovery.status === "accepted") return this.acceptRecovered(pending, recovery.receipt);
		if (recovery.status === "absent" && pending.phase === "submitting") {
			await this.authorize(true);
			this.store.transition(this.receiverId, pending.id, "prepared", undefined, this.now(), this.owner);
			return 0;
		}
		throw new DeliveryFailure(
			"Native acceptance could not be established. Inspect the native session and resolve this batch explicitly if recovery remains uncertain.",
			"delivery_outcome_unknown",
			"uncertain",
		);
	}

	private async acceptRecovered(pending: Pending, receipt: Receipt) {
		const submittedAt = pending.submittedAt;
		if (submittedAt === undefined)
			throw new DeliveryFailure("Submitted event has no receipt deadline.", "delivery_journal_invalid", "stop");
		if (pending.phase !== "accepted") {
			await this.authorize(true);
			if (!this.store.transition(this.receiverId, pending.id, "accepted", receipt, submittedAt, this.owner))
				return 0;
		}
		this.store.status(
			this.receiverId,
			this.now() - submittedAt > RECEIPT_OVERDUE_MS
				? {
						state: "needs_attention",
						code: "receipt_overdue",
						message:
							"Native receipt is overdue. Inspect the event and acknowledge it, or resolve the pending delivery before switching identities.",
					}
				: { state: pending.kind === "probe" ? "verifying" : "awaiting_acknowledgement" },
		);
		return WORKER_POLL_MS;
	}

	private failed(error: unknown) {
		this.close();
		if (!this.store.ownsWorker(this.receiverId, this.owner)) return WORKER_POLL_MS;
		const disposition = failureDisposition(error);
		const message = error instanceof Error ? error.message : String(error);
		const code = error instanceof DeliveryFailure ? error.code : "delivery_failed";
		if (
			disposition !== "uncertain" &&
			!["delivery_reconnect", "delivery_disconnected", "reply_in_progress"].includes(code)
		)
			this.store.disconnect(this.receiverId);
		if (disposition === "stop") {
			this.store.disable(this.receiverId, { state: "needs_attention", code, message });
			return WORKER_POLL_MS;
		}
		const delay =
			disposition === "uncertain"
				? MAX_RETRY_DELAY_MS
				: retryDelay(this.attempts++, error instanceof DeliveryFailure ? error.retryAfterMs : 0, this.random);
		this.store.status(this.receiverId, {
			state: disposition === "uncertain" ? "needs_attention" : "retrying",
			code,
			message,
			retryAt: this.now() + delay,
		});
		return Math.min(WORKER_POLL_MS, delay);
	}
}

export async function runReceiver(engine: ReceiverEngine, enabled: () => boolean, signal: AbortSignal) {
	const cancel = () => engine.close();
	signal.addEventListener("abort", cancel, { once: true });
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
					const timer = setTimeout(finish, Math.min(delay, WORKER_POLL_MS));
					signal.addEventListener("abort", finish, { once: true });
					if (signal.aborted) finish();
				});
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		engine.close();
	}
}
