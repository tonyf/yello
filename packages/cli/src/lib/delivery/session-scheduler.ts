export type CapacityWait = Readonly<{ position: string; bytes: number; granted: boolean }>;

/** Content and reservations share one budget. FIFO waiters reserve before a stream reopens. */
export class CapacityLedger {
	private readonly buffered = new Map<string, number>();
	private readonly waiting = new Map<string, CapacityWait>();
	constructor(
		private readonly limit: number,
		private readonly onGrant: () => void = () => {},
	) {}
	private used() {
		return this.snapshot().buffered + this.snapshot().reserved;
	}
	private fits(bytes: number) {
		const used = this.used();

		return used === 0 || used + bytes <= this.limit;
	}
	blocked(child: string) {
		return this.waiting.get(child)?.granted === false;
	}
	wait(child: string) {
		return this.waiting.get(child);
	}
	reserve(child: string, position: string, bytes: number) {
		const previous = this.waiting.get(child);

		if (previous) {
			if (previous.position !== position) throw new Error("capacity_source_changed");

			if (bytes <= previous.bytes) return previous.granted;
		}

		this.waiting.set(child, { position, bytes, granted: false });
		this.grant();

		return this.waiting.get(child)?.granted === true;
	}
	consume(child: string, bufferedDelta: number) {
		const grant = this.waiting.get(child);

		if (!grant?.granted || bufferedDelta > grant.bytes) throw new Error("invalid_capacity_grant");
		this.waiting.delete(child);
		this.buffered.set(child, (this.buffered.get(child) ?? 0) + bufferedDelta);
		this.grant();
	}
	/** Called synchronously with ACK/disposal. Never reconstruct from asynchronous snapshots. */
	release(child: string, bytes: number) {
		const current = this.buffered.get(child) ?? 0;

		if (bytes < 0 || bytes > current) throw new Error("invalid_capacity_release");
		this.buffered.set(child, current - bytes);
		this.grant();
	}
	cancel(child: string) {
		this.waiting.delete(child);
		this.grant();
	}
	retire(child: string) {
		this.waiting.delete(child);
		this.buffered.delete(child);
		this.grant();
	}
	private grant() {
		let granted = false;

		for (const [child, wait] of this.waiting) {
			if (wait.granted) continue;

			if (!this.fits(wait.bytes)) break;
			this.waiting.set(child, { ...wait, granted: true });
			granted = true;
		}

		if (granted) this.onGrant();
	}
	snapshot() {
		return {
			buffered: [...this.buffered.values()].reduce((sum, bytes) => sum + bytes, 0),
			reserved: [...this.waiting.values()].reduce((sum, wait) => sum + (wait.granted ? wait.bytes : 0), 0),
			waiting: [...this.waiting.values()].filter((wait) => !wait.granted).length,
		};
	}
}
