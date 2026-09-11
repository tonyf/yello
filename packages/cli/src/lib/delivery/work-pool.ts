import { PendingQueue } from "./pending-queue";

export type QueueOutcome = { kind: "completed" } | { kind: "cancelled-before-start" };

type Work = {
	run(): Promise<void>;
	promise: Promise<QueueOutcome>;
	resolve(value: QueueOutcome): void;
	reject(error: unknown): void;
};

/** Coalesced work with FIFO service in each priority class. Callers own cancellation. */
export class WorkPool {
	private readonly work = new Map<string, Work>();
	private readonly urgent = new PendingQueue<Work>();
	private readonly ordinary = new PendingQueue<Work>();
	private readonly active = new Set<string>();
	private readonly order = new PriorityOrder();
	private closed = false;
	constructor(private readonly concurrency: number) {
		if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("invalid_concurrency");
	}
	get pendingCount() {
		return this.urgent.size + this.ordinary.size;
	}
	get activeCount() {
		return this.active.size;
	}
	get size() {
		return this.work.size;
	}
	has(key: string) {
		return this.work.has(key);
	}

	promote(key: string) {
		const work = this.ordinary.get(key);

		if (!work) return;
		this.ordinary.delete(key);
		this.urgent.set(key, work);
	}

	schedule(key: string, run: () => Promise<void>, priority = false) {
		const existing = this.work.get(key);

		if (existing) return existing.promise;

		if (this.closed) return Promise.reject(new Error("pool_closed"));
		const result = Promise.withResolvers<QueueOutcome>();
		const work = { run, ...result };
		this.work.set(key, work);
		(priority ? this.urgent : this.ordinary).set(key, work);
		this.drain();

		return result.promise;
	}

	cancel(key: string) {
		const work = this.urgent.get(key) ?? this.ordinary.get(key);

		if (!work) return;
		this.urgent.delete(key);
		this.ordinary.delete(key);
		this.work.delete(key);
		work.resolve({ kind: "cancelled-before-start" });
	}

	private drain() {
		while (!this.closed && this.active.size < this.concurrency && this.pendingCount) {
			const next = this.order.next(this.urgent.first(), this.ordinary.first());

			if (!next) return;
			const [key, work] = next;
			this.urgent.delete(key);
			this.ordinary.delete(key);
			this.active.add(key);
			void this.execute(key, work);
		}
	}

	private async execute(key: string, work: Work) {
		try {
			await work.run();
			work.resolve({ kind: "completed" });
		} catch (error) {
			work.reject(error);
		} finally {
			this.active.delete(key);
			this.work.delete(key);
			this.drain();
		}
	}

	async settled(key: string) {
		await this.work.get(key)?.promise;
	}

	async close() {
		this.closed = true;

		for (const key of this.work.keys()) this.cancel(key);
		await Promise.allSettled([...this.work.values()].map((work) => work.promise));
	}
}

/** Prefer three urgent tasks, then one ordinary task; each class retains FIFO order. */
export class PriorityOrder {
	private streak = 0;
	next<T>(urgent: T | undefined, ordinary: T | undefined) {
		if (urgent !== undefined && (ordinary === undefined || this.streak < 3)) {
			this.streak++;

			return urgent;
		}

		if (ordinary !== undefined) this.streak = 0;

		return ordinary;
	}
}
