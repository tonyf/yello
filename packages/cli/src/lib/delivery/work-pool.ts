export type QueueOutcome = { kind: "completed" } | { kind: "cancelled-before-start" };

type Work = {
	priority: boolean;
	run(): Promise<void>;
	promise: Promise<QueueOutcome>;
	resolve(value: QueueOutcome): void;
	reject(error: unknown): void;
};

/** Coalesced work with FIFO service in each priority class. Callers own cancellation. */
export class WorkPool {
	private readonly work = new Map<string, Work>();
	private readonly queued = new Map<string, Work>();
	private readonly active = new Set<string>();
	private readonly order = new PriorityOrder();
	private closed = false;
	constructor(private readonly concurrency: number) {
		if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("invalid_concurrency");
	}
	get pendingCount() {
		return this.queued.size;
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
		const work = this.queued.get(key);

		if (!work || work.priority) return;
		work.priority = true;
		this.queued.delete(key);
		this.queued.set(key, work);
	}

	schedule(key: string, run: () => Promise<void>, priority = false) {
		const existing = this.work.get(key);

		if (existing) return existing.promise;

		if (this.closed) return Promise.reject(new Error("pool_closed"));
		const result = Promise.withResolvers<QueueOutcome>();
		const work = { run, priority, ...result };
		this.work.set(key, work);
		this.queued.set(key, work);
		this.drain();

		return result.promise;
	}

	cancel(key: string) {
		const work = this.queued.get(key);

		if (!work) return;
		this.queued.delete(key);
		this.work.delete(key);
		work.resolve({ kind: "cancelled-before-start" });
	}

	private drain() {
		while (!this.closed && this.active.size < this.concurrency && this.queued.size) {
			const next = this.order.next(this.queued, ([, work]) => work.priority);

			if (!next) return;
			const [key, work] = next;
			this.queued.delete(key);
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

		for (const key of this.queued.keys()) this.cancel(key);
		await Promise.allSettled([...this.work.values()].map((work) => work.promise));
	}
}

/** Prefer three urgent tasks, then one ordinary task; each class retains FIFO order. */
export class PriorityOrder {
	private streak = 0;
	next<T>(entries: Iterable<T>, priority: (entry: T) => boolean, eligible: (entry: T) => boolean = () => true) {
		let urgent: T | undefined, ordinary: T | undefined;

		for (const entry of entries) {
			if (!eligible(entry)) continue;

			if (priority(entry)) urgent ??= entry;
			else ordinary ??= entry;

			if (urgent !== undefined && ordinary !== undefined) break;
		}

		if (urgent !== undefined && (ordinary === undefined || this.streak < 3)) {
			this.streak++;

			return urgent;
		}

		if (ordinary !== undefined) this.streak = 0;

		return ordinary;
	}
}
