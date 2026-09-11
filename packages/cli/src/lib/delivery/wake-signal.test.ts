import { expect, test } from "bun:test";
import { TestClock } from "./fixtures/test-clock";
import { WakeSignal } from "./wake-signal";

test("wakes coalesce before a wait and cancel an outstanding deadline", async () => {
	const clock = new TestClock(),
		wake = new WakeSignal(),
		lifetime = new AbortController();

	let completed = 0;

	const wait = () =>
		wake.wait(clock, 30000, lifetime.signal).then(() => {
			completed++;
		});

	wake.wake();
	wake.wake();
	await wait();
	expect(completed).toBe(1);
	expect(clock.pending).toBe(0);
	const pending = wait();
	await clock.advance(10000);
	expect(completed).toBe(1);
	wake.wake();
	await pending;
	expect(completed).toBe(2);
	expect(clock.pending).toBe(0);
	const aborted = wait();
	lifetime.abort();
	await aborted;
	expect(clock.pending).toBe(0);
});

test("a deadline wakes once and abort can stop an indefinite wait", async () => {
	const clock = new TestClock(),
		wake = new WakeSignal(),
		lifetime = new AbortController();

	let completed = false;

	const pending = wake.wait(clock, 300, lifetime.signal).then(() => {
		completed = true;
	});

	await clock.advance(299);
	expect(completed).toBe(false);
	await clock.advance(1);
	await pending;
	expect(completed).toBe(true);
	const indefinite = wake.wait(clock, Infinity, lifetime.signal);
	expect(clock.pending).toBe(0);
	lifetime.abort();
	await indefinite;
});
