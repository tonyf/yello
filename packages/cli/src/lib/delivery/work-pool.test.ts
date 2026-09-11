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
