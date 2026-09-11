import type { LifecycleClock } from "../lifecycle-types";

export class TestClock implements LifecycleClock {
	private time = 0;
	private readonly timers = new Map<symbol, { at: number; wake: () => void }>();
	now = () => this.time;
	wallNow = () => Date.UTC(2026, 8, 10) + this.time;
	schedule(at: number, wake: () => void) {
		const id = Symbol();
		this.timers.set(id, { at, wake });

		return () => {
			this.timers.delete(id);
		};
	}
	get pending() {
		return this.timers.size;
	}
	async flush() {
		for (let i = 0; i < 40; i++) await Promise.resolve();
	}
	async advance(ms: number) {
		const end = this.time + ms;
		await this.flush();

		for (;;) {
			const next = [...this.timers.entries()]
				.filter(([, timer]) => timer.at <= end)
				.sort((a, b) => a[1].at - b[1].at)[0];

			if (!next) break;
			this.time = Math.max(this.time, next[1].at);
			this.timers.delete(next[0]);
			next[1].wake();
			await this.flush();
		}

		this.time = end;
		await this.flush();
	}
}
