type PullCallbacks = {
	pull: (distance: number) => void;
	release: () => void;
	cancel: () => void;
};

/** Wheel input has no finger-up event; release on sustained deceleration or a quiet gap. */
export class WheelPull {
	private distance = 0;
	private peak = 0;
	private previous = 0;
	private decayStarted: number | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	released = false;

	constructor(private callbacks: PullCallbacks) {}

	get active() {
		return this.distance > 0;
	}

	move(amount: number) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.release();
			this.reset();
		}, 120);

		// Once released, the remaining momentum may neither move the spring nor start another refresh.
		if (this.released) return;
		const now = Date.now();

		if (amount < this.previous && this.decayStarted === null) this.decayStarted = now;

		if (amount > this.previous) this.decayStarted = null;
		this.peak = Math.max(this.peak, amount);
		this.previous = amount;
		this.distance += amount;
		this.callbacks.pull(this.distance);

		// Several declining samples over roughly three 60 Hz frames distinguish momentum from one noisy delta.
		if (this.decayStarted !== null && now - this.decayStarted >= 48 && amount <= this.peak * 0.65) this.release();
	}

	cancel() {
		clearTimeout(this.timer);

		if (this.active && !this.released) this.callbacks.cancel();
		this.reset();
	}

	dispose() {
		clearTimeout(this.timer);
	}

	private release() {
		if (!this.active || this.released) return;
		this.released = true;
		this.callbacks.release();
	}

	private reset() {
		this.distance = 0;
		this.peak = 0;
		this.previous = 0;
		this.decayStarted = null;
		this.released = false;
	}
}
