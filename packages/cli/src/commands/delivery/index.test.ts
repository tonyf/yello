import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SESSION_COMMAND_BUDGET_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { deadline, selected } from "@/lib/delivery/fixtures/journal";
import { lifecycleFixture } from "@/lib/delivery/fixtures/lifecycle";

const resetRefusalBudgetMs = 550;

test("reset refuses a live database handle, including an endpoint holder", () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	f.journal.acquireEndpoint(r.id, r.assignment_revision, "maintenance", Date.now(), deadline());
	expect(() =>
		DeliveryDatabase.reset({ configDir: f.configDir, deadline: performance.now() + resetRefusalBudgetMs }),
	).toThrow(expect.objectContaining({ code: "receiver_locked" }));
	expect(existsSync(join(f.configDir, "delivery", "journal.sqlite"))).toBe(true);
	expect(existsSync(join(f.configDir, "delivery", "journal.reset"))).toBe(false);
});

test("reset command never interprets SQLite, removes files, and completes an interrupted marker", () => {
	const f = lifecycleFixture();
	f.raw.close();
	f.database.close();
	const directory = join(f.configDir, "delivery");
	for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.reset"])
		writeFileSync(join(directory, name), "unsupported");
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	expect(() => read.transaction(performance.now() + SESSION_COMMAND_BUDGET_MS, () => null)).toThrow(
		expect.objectContaining({ code: "journal_unavailable" }),
	);
	read.close();
	expect(DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS })).toEqual({
		discarded: true,
	});
	for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.reset"])
		expect(existsSync(join(directory, name))).toBe(false);
	expect(DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS })).toEqual({
		discarded: false,
	});
});

test.todo("§15.2 delivery read decodes and fences model actions (package 4)", () => {});
test.todo("§15.3 delivery ack acknowledges message and probe selectors (package 4)", () => {});
test.todo("§15.4 delivery reply uses deterministic reply IDs (package 4)", () => {});
test.todo("§15.6 delivery resolve performs explicit batch recovery (package 4)", () => {});
test.todo("§15.8 delivery forget-source performs source recovery (package 4)", () => {});
test.todo("§12.2 delivery run owns the worker process body (package 4)", () => {});
