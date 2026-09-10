type Work = { run(): Promise<void>; promise: Promise<void>; resolve(): void; reject(error: unknown): void };

/** FIFO work with one queued/running item per key. Callers retain ownership of cancellation. */
export class WorkPool {
	private readonly work = new Map<string, Work>();
	private readonly queued = new Map<string, Work>();
	private readonly active = new Set<string>();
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

	schedule(key: string, run: () => Promise<void>) {
		const existing = this.work.get(key);

		if (existing) return existing.promise;

		if (this.closed) return Promise.reject(new Error("pool_closed"));
		const result = Promise.withResolvers<void>();
		const work = { run, ...result };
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
		work.resolve();
	}

	private drain() {
		while (!this.closed && this.active.size < this.concurrency && this.queued.size) {
			const next = this.queued.entries().next().value;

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
			work.resolve();
		} catch (error) {
			work.reject(error);
		} finally {
			this.active.delete(key);
			this.work.delete(key);
			this.drain();
		}
	}

	async close() {
		this.closed = true;

		for (const key of this.queued.keys()) this.cancel(key);
		await Promise.allSettled([...this.work.values()].map((work) => work.promise));
	}
}
