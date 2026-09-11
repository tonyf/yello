import { afterEach, expect, test } from "bun:test";
import { ControlAdmission, type AdmissionLane } from "./control-admission";
import { TestClock } from "./fixtures/test-clock";

const pools: ControlAdmission[] = [];

const gates: ReturnType<typeof Promise.withResolvers<void>>[] = [];

function fixture() {
	const clock = new TestClock();
	const pool = new ControlAdmission(clock);
	pools.push(pool);
	const calls: string[] = [];
	const failures: unknown[] = [];

	return {
		pool,
		clock,
		calls,
		failures,
		offer(key: string, lane: AdmissionLane, retained = false, held = false) {
			const gate = Promise.withResolvers<void>();

			if (held) gates.push(gate);
			else gate.resolve();
			pool.offer(
				key,
				lane,
				async () => {
					calls.push(key);
					await gate.promise;
				},
				(error) => failures.push(error),
				retained,
			);

			return { done: pool.join(key), release: gate.resolve };
		},
	};
}

afterEach(async () => {
	for (const gate of gates.splice(0)) gate.resolve();

	for (const pool of pools.splice(0)) await pool.close();
});

test.each([true, false])("membership priority changing to %s preserves identity and wait age", async (retained) => {
	const f = fixture();
	const active = f.offer("active", "membership", false, true);
	await f.clock.flush();
	const moving = f.offer("moving", "membership", !retained);
	const target = f.offer("target", "membership", retained);
	const other = f.offer("other", "membership", !retained);
	await f.clock.advance(1000);
	f.pool.setPriority("moving", retained);
	f.pool.setPriority("moving", retained);
	f.pool.setPriority("active", true);
	f.pool.setPriority("missing", true);
	expect(f.pool.join("moving")).toBe(moving.done);
	expect(f.pool.snapshot().membership).toEqual({ active: 1, queued: 3, oldestWaitMs: 1000 });
	active.release();
	await Promise.all([active.done, moving.done, target.done, other.done]);
	expect(f.calls).toEqual(
		retained ? ["active", "target", "moving", "other"] : ["active", "other", "target", "moving"],
	);
	expect(f.failures).toEqual([]);
});

test("lane moves preserve waiters, cancel queued priorities, and release foreground independently", async () => {
	const f = fixture();
	const foreground = f.offer("foreground", "foreground", false, true);

	const background = [
		f.offer("background-a", "background", false, true),
		f.offer("background-b", "background", false, true),
	];

	const membership = f.offer("membership", "membership", false, true);
	await f.clock.flush();
	const moved = f.offer("moved", "background");
	const first = f.offer("first", "foreground");
	const canceled = f.offer("canceled", "membership", true);
	f.pool.move("moved", "foreground");
	f.pool.move("moved", "foreground");
	f.pool.setPriority("moved", true);
	expect(f.pool.join("moved")).toBe(moved.done);
	f.pool.cancel("canceled");
	expect(await canceled.done).toEqual({ kind: "cancelled-before-start" });
	foreground.release();
	await Promise.all([foreground.done, first.done, moved.done]);
	expect(f.calls.slice(-2)).toEqual(["first", "moved"]);
	expect(f.pool.snapshot()).toMatchObject({ background: { active: 2 }, membership: { active: 1, queued: 0 } });

	for (const task of background) task.release();
	membership.release();
	await Promise.all([...background.map((task) => task.done), membership.done]);
	expect(f.failures).toEqual([]);
	expect(f.pool.activeCount).toBe(0);
});
