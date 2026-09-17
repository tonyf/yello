type PullCallbacks = {
	pull: (distance: number) => boolean;
	release: () => void;
	cancel: () => void;
};

/** Wheel input has no finger-up event; release on sustained deceleration or a quiet gap. */
export class WheelPull {
	private distance = 0;
	private peak = 0;
	private ready = false;
	private releasedAt = 0;
	private tailMinimum = Infinity;
	private previous = 0;
	private decayStarted: number | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	released = false;

	constructor(private callbacks: PullCallbacks) {}

	get active() {
		return this.distance > 0;
	}

	move(amount: number, canStart = true) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.release();
			this.reset();
		}, 120);

		// Once released, the remaining momentum may neither move the spring nor start another refresh.
		if (this.released) {
			if (!this.startsNewSwipe(amount, canStart)) return;
			this.reset();
		}

		const now = Date.now();

		if (amount < this.previous && this.decayStarted === null) this.decayStarted = now;

		if (amount > this.previous) this.decayStarted = null;
		this.peak = Math.max(this.peak, amount);
		this.previous = amount;
		this.distance += amount;
		this.ready = this.callbacks.pull(this.distance);

		// Several declining samples over roughly three 60 Hz frames distinguish momentum from one noisy delta.
		if (this.ready && this.decayStarted !== null && now - this.decayStarted >= 48 && amount <= this.peak * 0.65)
			this.release();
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

		if (!this.ready) {
			this.callbacks.cancel();

			return;
		}

		this.released = true;
		this.releasedAt = Date.now();
		this.tailMinimum = this.previous;
		this.callbacks.release();
	}

	private startsNewSwipe(amount: number, canStart: boolean) {
		// A fresh acceleration above the consumed tail is new input, even if the tail never became fully quiet.
		const fresh = canStart && Date.now() - this.releasedAt >= 120 && amount >= Math.max(6, this.tailMinimum * 2);

		if (amount > 0) this.tailMinimum = Math.min(this.tailMinimum, amount);

		return fresh;
	}

	private reset() {
		this.distance = 0;
		this.ready = false;
		this.releasedAt = 0;
		this.tailMinimum = Infinity;
		this.peak = 0;
		this.previous = 0;
		this.decayStarted = null;
		this.released = false;
	}
}
