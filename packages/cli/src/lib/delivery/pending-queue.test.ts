import { expect, test } from "bun:test";
import { PendingQueue } from "./pending-queue";

test("peeking retains FIFO order through head replacement and cancellation", () => {
	const queue = new PendingQueue<number>();
	queue.set("first", 1);
	queue.set("second", 2);
	queue.set("third", 3);
	expect(queue.first()).toEqual(["first", 1]);
	expect(queue.first()).toEqual(["first", 1]);
	queue.set("first", 10);
	expect(queue.first()).toEqual(["first", 10]);
	queue.delete("second");
	expect(queue.first()).toEqual(["first", 10]);
	queue.delete("first");
	expect(queue.first()).toEqual(["third", 3]);
	expect(queue.size).toBe(1);
});

test("a canceled key returns at the tail and an exhausted queue accepts new work", () => {
	const queue = new PendingQueue<number>();
	expect(queue.first()).toBeUndefined();
	queue.set("first", 1);
	queue.set("second", 2);
	expect(queue.first()).toEqual(["first", 1]);
	queue.delete("first");
	queue.set("first", 3);
	expect(queue.first()).toEqual(["second", 2]);
	queue.delete("second");
	expect(queue.first()).toEqual(["first", 3]);
	queue.delete("first");
	expect(queue.first()).toBeUndefined();
	queue.set("refill", 4);
	expect(queue.first()).toEqual(["refill", 4]);
	queue.delete("refill");
	queue.set("next", 5);
	expect(queue.first()).toEqual(["next", 5]);
});
