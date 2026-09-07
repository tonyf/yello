import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryStore } from "@/lib/service/store";

test("explicit replay archives a legacy journal byte-for-byte and old binaries cannot consume its replacement", () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-migration-"));
	const store = new DeliveryStore(directory),
		db = new Database(join(directory, "wakeups.sqlite"));
	const source = {
		kind: "chat" as const,
		id: "30000000-0000-4000-8000-000000000001",
		generation: "40000000-0000-4000-8000-000000000001",
	};
	const config = JSON.stringify({ version: 1, name: "old", enabled: true, scope: { chatId: source.id } });
	const journal = '{ "cursor": 987, "pending": { "batchId": "unresolved", "nextCursor": 999 } }';
	try {
		db.query("INSERT INTO bindings VALUES (?, ?, ?)").run("old", config, journal);
		expect(() => store.migrateLegacy("old", source, "5", false)).toThrow("pending batch");
		expect(store.legacyBindings()[0]?.journal.cursor).toBe(987);
		expect(() => store.migrateLegacy("old", { ...source, id: crypto.randomUUID() }, "5", true)).toThrow(
			"original scope",
		);
		store.migrateLegacy("old", source, "5", true);
		expect(store.get("old")).toMatchObject({
			config: { version: 2, enabled: false, source, replayFromSeqNum: "5" },
			journal: { nextSeqNum: "5", routeRegistered: false, pending: null },
		});
		expect(db.query("SELECT config, journal FROM legacy_bindings WHERE name = 'old'").get()).toEqual({
			config,
			journal,
		});
		expect(store.legacyBindings()).toEqual([]);
		expect(() => store.setEnabled("old", true)).toThrow("reserving");
		expect(() => store.migrateLegacy("old", source, "99", true)).toThrow("already migrated");
	} finally {
		db.close();
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});
