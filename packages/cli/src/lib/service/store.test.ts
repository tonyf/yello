import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryStore } from "@/lib/service/store";

test("leases distinguish a reused PID and preserve a new owner's token", () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-lease-"));
	try {
		const store = new DeliveryStore(directory);
		const db = new Database(join(directory, "wakeups.sqlite"));
		expect(store.isLeaseActive("worker")).toBe(false);
		const release = store.leaseKey("worker");
		expect(store.isLeaseActive("worker")).toBe(true);
		expect(() => store.leaseKey("worker")).toThrow("already owns");
		db.query("UPDATE leases SET processStart = 'previous process' WHERE key = 'worker'").run();
		expect(store.isLeaseActive("worker")).toBe(false);
		const replacement = store.leaseKey("worker");
		release();
		expect(() => store.leaseKey("worker")).toThrow("already owns");
		replacement();
		expect(store.isLeaseActive("worker")).toBe(false);
		store.leaseKey("worker")();
		db.close();
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("legacy live PID leases migrate conservatively", () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-lease-"));
	try {
		const db = new Database(join(directory, "wakeups.sqlite"));
		db.exec("CREATE TABLE leases (key TEXT PRIMARY KEY, pid INTEGER NOT NULL, token TEXT NOT NULL)");
		db.query("INSERT INTO leases VALUES (?, ?, ?)").run("worker", process.pid, "old");
		const store = new DeliveryStore(directory);
		expect(store.isLeaseActive("worker")).toBe(true);
		expect(() => store.leaseKey("worker")).toThrow("already owns");
		db.close();
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
