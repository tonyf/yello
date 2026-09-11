import { expect, test } from "bun:test";
import { CapacityLedger } from "./session-scheduler";

test("T12 FIFO grants reserve capacity before any waiting stream reopens", () => {
	const ledger = new CapacityLedger(100);
	expect(ledger.reserve("a", "0", 80)).toBe(true);
	ledger.consume("a", 80);
	expect(ledger.reserve("b", "0", 60)).toBe(false);
	expect(ledger.reserve("c", "0", 20)).toBe(false);
	ledger.release("a", 20);
	expect(ledger.wait("b")?.granted).toBe(false);
	ledger.release("a", 40);
	expect(ledger.wait("b")?.granted).toBe(true);
	expect(ledger.wait("c")?.granted).toBe(true);
	expect(ledger.snapshot()).toEqual({ buffered: 20, reserved: 80, waiting: 0 });
	ledger.consume("b", 60);
	expect(() => ledger.consume("b", 60)).toThrow("invalid_capacity_grant");
	ledger.cancel("c");
	ledger.retire("a");
	ledger.retire("a");
	expect(ledger.snapshot()).toEqual({ buffered: 60, reserved: 0, waiting: 0 });
});

test("T12 oversized singleton excludes every other reservation until released", () => {
	const ledger = new CapacityLedger(100);
	expect(ledger.reserve("large", "0", 200)).toBe(true);
	expect(ledger.reserve("small", "0", 1)).toBe(false);
	ledger.consume("large", 200);
	expect(ledger.snapshot()).toEqual({ buffered: 200, reserved: 0, waiting: 1 });
	ledger.retire("large");
	expect(ledger.snapshot()).toEqual({ buffered: 0, reserved: 1, waiting: 0 });
	ledger.consume("small", 1);
});

test("T12 changed record size reacquires capacity and source changes are rejected", () => {
	const ledger = new CapacityLedger(100);
	ledger.reserve("a", "0", 50);
	ledger.consume("a", 50);
	ledger.reserve("b", "0", 50);
	expect(ledger.reserve("b", "0", 80)).toBe(false);
	expect(ledger.snapshot()).toEqual({ buffered: 50, reserved: 0, waiting: 1 });
	expect(() => ledger.reserve("b", "1", 80)).toThrow("capacity_source_changed");
	ledger.release("a", 50);
	expect(ledger.wait("b")).toEqual({ position: "0", bytes: 80, granted: true });
});
