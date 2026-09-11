import type { LifecycleClock } from "./lifecycle-types";

/** A coalesced, single-consumer wakeup. Signals arriving before a wait are retained. */
export class WakeSignal {
	private pending = false;
	private waiting?: () => void;
	wake() {
		this.pending = true;
		this.waiting?.();
	}
	wait(clock: LifecycleClock, at: number, signal: AbortSignal): Promise<void> {
		if (this.pending || signal.aborted) {
			this.pending = false;

			return Promise.resolve();
		}

		return new Promise((resolve) => {
			const done = () => {
				cancel();
				signal.removeEventListener("abort", done);
				this.waiting = undefined;
				this.pending = false;
				resolve();
			};

			const cancel = Number.isFinite(at) ? clock.schedule(at, done) : () => {};

			this.waiting = done;
			signal.addEventListener("abort", done, { once: true });
		});
	}
}
