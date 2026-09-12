import { expect, test } from "bun:test";
import { WorkPool } from "./work-pool";

test("FIFO service limits concurrent work and coalesces duplicate queued/running keys", async () => {
	const pool = new WorkPool(1);
	const gate = Promise.withResolvers<void>();
	const calls: string[] = [];

	const first = pool.schedule("a", async () => {
		calls.push("a");
		await gate.promise;
	});

	const duplicate = pool.schedule("a", async () => {
		throw new Error("duplicate must not run");
	});

	const second = pool.schedule("b", async () => {
		calls.push("b");
	});

	const third = pool.schedule("c", async () => {
		calls.push("c");
	});

	expect(first).toBe(duplicate);
	expect(pool.activeCount).toBe(1);
	expect(pool.pendingCount).toBe(2);
	gate.resolve();
	await Promise.all([first, second, third]);
	expect(calls).toEqual(["a", "b", "c"]);
	await pool.close();
});

test("canceling queued input performs no native attempt and a failed task does not block others", async () => {
	const pool = new WorkPool(1);
	const gate = Promise.withResolvers<void>();

	const first = pool.schedule("a", async () => {
		await gate.promise;
		throw new Error("rejected");
	});

	const observed = first.catch((error: Error) => error.message);
	let canceledRan = false;

	const canceled = pool.schedule("b", async () => {
		canceledRan = true;
	});

	pool.cancel("b");
	let thirdRan = false;

	const third = pool.schedule("c", async () => {
		thirdRan = true;
	});

	gate.resolve();
	await Promise.all([observed, canceled, third]);
	expect(await observed).toBe("rejected");
	expect(canceledRan).toBe(false);
	expect(thirdRan).toBe(true);
	await pool.close();
	await expect(pool.schedule("d", async () => {})).rejects.toThrow("pool_closed");
});

test("T16 canceled queued work reports cancellation instead of a successful initialization", async () => {
	const pool = new WorkPool(1),
		gate = Promise.withResolvers<void>();

	const active = pool.schedule("old:read", () => gate.promise);

	const canceled = pool.schedule("old:initialize", async () => {
		throw new Error("must not initialize");
	});

	pool.cancel("old:initialize");
	expect(await canceled).toEqual({ kind: "cancelled-before-start" });
	const replacement = pool.schedule("new:initialize", async () => {});
	gate.resolve();
	expect(await active).toEqual({ kind: "completed" });
	expect(await replacement).toEqual({ kind: "completed" });
	await pool.close();
	expect(pool.size).toBe(0);
});

test("promotion preserves completion identity and serves hints in their arrival order", async () => {
	const pool = new WorkPool(1),
		gate = Promise.withResolvers<void>();

	const first = pool.schedule("active", () => gate.promise);
	const calls: string[] = [];

	const older = pool.schedule("older-sweep", async () => {
		calls.push("older-sweep");
	});

	const hinted = pool.schedule("first-hint", async () => {
		calls.push("first-hint");
	});

	const ordinary = pool.schedule("ordinary", async () => {
		calls.push("ordinary");
	});

	pool.promote("first-hint");
	pool.promote("older-sweep");

	for (let i = 0; i < 100; i++) pool.promote("first-hint");
	pool.promote("active");
	expect(
		pool.schedule("first-hint", async () => {
			throw new Error("Duplicate");
		}),
	).toBe(hinted);
	expect(pool.size).toBe(4);
	gate.resolve();
	await Promise.all([first, older, hinted, ordinary]);
	expect(calls).toEqual(["first-hint", "older-sweep", "ordinary"]);
	await pool.close();
});

test("urgent work cannot starve sweep work and canceled urgent work never starts", async () => {
	const pool = new WorkPool(1),
		gate = Promise.withResolvers<void>();

	const pending = [pool.schedule("active", () => gate.promise)];
	const calls: string[] = [];

	for (let i = 0; i < 2; i++)
		pending.push(
			pool.schedule(`sweep-${i}`, async () => {
				calls.push(`sweep-${i}`);
			}),
		);

	for (let i = 0; i < 10; i++)
		pending.push(
			pool.schedule(
				`hint-${i}`,
				async () => {
					calls.push(`hint-${i}`);
				},
				true,
			),
		);

	const canceled = pool.schedule(
		"canceled",
		async () => {
			throw new Error("Canceled work ran");
		},
		true,
	);

	pool.cancel("canceled");
	expect(await canceled).toEqual({ kind: "cancelled-before-start" });
	gate.resolve();
	await Promise.all(pending);
	expect(calls.slice(0, 8)).toEqual([
		"hint-0",
		"hint-1",
		"hint-2",
		"sweep-0",
		"hint-3",
		"hint-4",
		"hint-5",
		"sweep-1",
	]);
	expect(calls).toHaveLength(12);
	await pool.close();
	expect(pool.size).toBe(0);
});
