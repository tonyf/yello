import type { DeliveryCoordinator } from "@/lib/delivery/coordinator";
import { CliError } from "@/lib/json-output";

type Entry = { agentId: string; pending: Promise<DeliveryCoordinator>; users: number; lastUsed: number };

/** Memory admission only. Dropping an idle entry never releases or replaces its durable fence. */
export class ManagedWriterPool {
	private readonly entries = new Map<string, Entry>();
	private readonly operations = new Set<Promise<void>>();
	private closed = false;
	private readonly sweep: ReturnType<typeof setInterval>;
	constructor(
		private readonly limits = { perAgent: 64, total: 500, idleMs: 15 * 60_000 },
		private readonly now = Date.now,
	) {
		this.sweep = setInterval(() => this.prune(), Math.min(60_000, limits.idleMs));
		this.sweep.unref();
	}
	private prune() {
		for (const [key, entry] of this.entries)
			if (!entry.users && this.now() - entry.lastUsed >= this.limits.idleMs) this.entries.delete(key);
	}
	private evict(agentId?: string) {
		let oldest: [string, Entry] | undefined;

		for (const item of this.entries)
			if (
				!item[1].users &&
				(agentId === undefined || item[1].agentId === agentId) &&
				(!oldest || item[1].lastUsed < oldest[1].lastUsed)
			)
				oldest = item;

		if (!oldest)
			throw new CliError("Cloud writers are busy. Retry after pending operations finish.", "writer_capacity", 503);
		this.entries.delete(oldest[0]);
	}
	private admit(agentId: string) {
		if ([...this.entries.values()].filter((item) => item.agentId === agentId).length >= this.limits.perAgent)
			this.evict(agentId);

		if (this.entries.size >= this.limits.total) this.evict();
	}
	async use<T>(
		key: string,
		agentId: string,
		replace: boolean,
		create: () => Promise<DeliveryCoordinator>,
		run: (writer: DeliveryCoordinator) => Promise<T>,
	) {
		if (this.closed) throw new CliError("Cloud gateway is stopping.", "gateway_stopping", 503);
		this.prune();
		const previous = this.entries.get(key);

		if (replace && previous?.users)
			throw new CliError("Wait for this writer's pending operations before recovery.", "writer_busy", 409);
		let entry = previous;

		if (!entry || replace) {
			if (!entry) this.admit(agentId);

			const pending = (async () => {
				if (previous) await (await previous.pending).settled();

				return create();
			})().catch((error) => {
				if (this.entries.get(key)?.pending === pending) this.entries.delete(key);
				throw error;
			});

			entry = { agentId, pending, users: 0, lastUsed: this.now() };
			this.entries.set(key, entry);
		}

		// Pin before awaiting initialization, authorization, or a queued send.
		entry.users++;
		const finished = Promise.withResolvers<void>();
		this.operations.add(finished.promise);

		try {
			return await run(await entry.pending);
		} finally {
			entry.users--;
			entry.lastUsed = this.now();
			this.operations.delete(finished.promise);
			finished.resolve();
		}
	}
	async close() {
		this.closed = true;
		clearInterval(this.sweep);
		await Promise.all(this.operations);
		await Promise.allSettled([...this.entries.values()].map(async (entry) => (await entry.pending).settled()));
		this.entries.clear();
	}
}
