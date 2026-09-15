import { afterEach, expect, it, vi } from "vitest";
import traces from "./trackpad-gestures.json";
import { WheelPull } from "./wheel-pull";

afterEach(() => vi.useRealTimers());

// Timestamp offsets and wheel deltas from three physical trackpad swipes that reproduced the sticky release.
it.each(traces.map((trace, index) => ({ trace, index })))(
	"releases captured swipe $index before its momentum tail finishes",
	async ({ trace }) => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const releasedAt: number[] = [];
		const pull = vi.fn((distance: number) => distance >= 120);
		const cancel = vi.fn();
		const gesture = new WheelPull({ pull, release: () => releasedAt.push(Date.now()), cancel });
		let previous = 0;

		for (const [at, _x, y] of trace) {
			await vi.advanceTimersByTimeAsync(at - previous);
			previous = at;

			if (y < 0 || gesture.released) gesture.move(-y);
		}

		await vi.advanceTimersByTimeAsync(200);
		expect(releasedAt).toHaveLength(1);
		expect(releasedAt[0]).toBeLessThan(500);
		expect(releasedAt[0]).toBeLessThan(trace.at(-1)![0]);
		expect(cancel).not.toHaveBeenCalled();
		const pulls = pull.mock.calls.length;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(pull).toHaveBeenCalledTimes(pulls);
		gesture.dispose();
	},
);
