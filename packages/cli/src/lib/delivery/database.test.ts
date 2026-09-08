import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION } from "./constants";
import { DeliveryDatabase, databasePath, deliveryDirectory } from "./database";
import { DeliveryFailure } from "./errors";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

function root() {
	const directory = mkdtempSync(join(tmpdir(), "yello-delivery-db-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}
function track<T extends { close(): void }>(database: T) {
	cleanup.push(() => {
		try {
			database.close();
		} catch {
			/* already closed */
		}
	});
	return database;
}
function version(database: DeliveryDatabase) {
	return database.handle.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
}
function tables(database: DeliveryDatabase) {
	return database.handle
		.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
		.all()
		.map((row) => row.name);
}
function failure(operation: () => unknown) {
	try {
		operation();
	} catch (error) {
		return error;
	}
	throw new Error("Expected the operation to throw");
}

test("a fresh file receives the current schema in a directory only its owner can use", () => {
	const path = join(root(), "nested", "delivery", "receivers.sqlite");
	const database = track(DeliveryDatabase.open(path));
	expect(version(database)).toBe(SCHEMA_VERSION);
	expect(tables(database)).toEqual([
		"assignment_receiver",
		"chat_route",
		"identity_default",
		"inbox",
		"native_connection",
		"native_session",
		"receipt",
		"receiver",
		"reply_lock",
		"session_assignment",
		"source",
		"worker_lock",
	]);
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
	expect(database.readonly).toBe(false);
	expect(database.handle.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
});

test("reopening keeps the version and the data without rebuilding the schema", () => {
	const path = join(root(), "receivers.sqlite");
	const first = DeliveryDatabase.open(path);
	first.handle.query("INSERT INTO native_session VALUES (?,?)").run(41, "codex:thread");
	first.close();
	const second = track(DeliveryDatabase.open(path));
	expect(version(second)).toBe(SCHEMA_VERSION);
	expect(
		second.handle
			.query<{ context_key: string }, [number]>("SELECT context_key FROM native_session WHERE harness_pid=?")
			.get(41)?.context_key,
	).toBe("codex:thread");
});

test("a database from another schema version is refused without being altered", () => {
	const path = join(root(), "receivers.sqlite");
	const foreign = new Database(path, { create: true });
	foreign.exec("CREATE TABLE legacy(id TEXT); PRAGMA user_version=3;");
	foreign.close();
	for (const open of [() => DeliveryDatabase.open(path), () => DeliveryDatabase.openReadOnly(path)]) {
		const error = failure(open);
		expect(error).toBeInstanceOf(DeliveryFailure);
		expect((error as DeliveryFailure).code).toBe("delivery_version_unsupported");
		expect((error as DeliveryFailure).disposition).toBe("stop");
	}
	const inspect = track(new Database(path, { readonly: true }));
	expect(inspect.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(3);
	expect(inspect.query("SELECT 1 FROM sqlite_master WHERE name='legacy'").get()).toBeTruthy();
	expect(inspect.query("SELECT 1 FROM sqlite_master WHERE name='receiver'").get()).toBeNull();
});

test("a database with tables but no version stamp is refused", () => {
	const path = join(root(), "receivers.sqlite");
	const foreign = new Database(path, { create: true });
	foreign.exec("CREATE TABLE receiver(id TEXT PRIMARY KEY);");
	foreign.close();
	expect((failure(() => DeliveryDatabase.open(path)) as DeliveryFailure).code).toBe("delivery_version_unsupported");
	expect((failure(() => DeliveryDatabase.openReadOnly(path)) as DeliveryFailure).code).toBe(
		"delivery_version_unsupported",
	);
});

test("a newer schema version is refused too", () => {
	const path = join(root(), "receivers.sqlite");
	const created = DeliveryDatabase.open(path);
	created.handle.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`);
	created.close();
	expect((failure(() => DeliveryDatabase.open(path)) as DeliveryFailure).code).toBe("delivery_version_unsupported");
});

test("an empty pre-existing file is treated like a fresh database", () => {
	const path = join(root(), "receivers.sqlite");
	new Database(path, { create: true }).close();
	const database = track(DeliveryDatabase.open(path));
	expect(version(database)).toBe(SCHEMA_VERSION);
	expect(tables(database)).toContain("receiver");
});

test("the read-only view is null when the file is missing and never creates it", () => {
	const path = join(root(), "missing", "receivers.sqlite");
	expect(DeliveryDatabase.openReadOnly(path)).toBeNull();
	expect(existsSync(path)).toBe(false);
	expect(existsSync(join(path, ".."))).toBe(false);
});

test("the read-only view reads assignments but refuses every write", () => {
	const path = join(root(), "receivers.sqlite");
	const writer = track(DeliveryDatabase.open(path));
	writer.handle.query("INSERT INTO native_session VALUES (?,?)").run(7, "claude:s:main");
	const opened = DeliveryDatabase.openReadOnly(path);
	if (!opened) throw new Error("Expected a read-only database");
	const reader = track(opened);
	expect(reader.readonly).toBe(true);
	expect(version(reader)).toBe(SCHEMA_VERSION);
	expect(
		reader.handle
			.query<{ context_key: string }, [number]>("SELECT context_key FROM native_session WHERE harness_pid=?")
			.get(7)?.context_key,
	).toBe("claude:s:main");
	expect(() => reader.handle.query("INSERT INTO native_session VALUES (?,?)").run(8, "codex:t")).toThrow(/readonly/i);
	expect(() => reader.transaction(() => reader.handle.exec("DELETE FROM native_session"))).toThrow(/readonly/i);
	expect(writer.handle.query<{ n: number }, []>("SELECT count(*) AS n FROM native_session").get()?.n).toBe(1);
});

test("transactions roll back on failure and nest as savepoints", () => {
	const database = track(DeliveryDatabase.open(join(root(), "receivers.sqlite")));
	const count = () => database.handle.query<{ n: number }, []>("SELECT count(*) AS n FROM native_session").get()?.n;
	expect(() =>
		database.transaction(() => {
			database.handle.query("INSERT INTO native_session VALUES (?,?)").run(1, "codex:a");
			throw new Error("abort");
		}),
	).toThrow("abort");
	expect(count()).toBe(0);
	const result = database.transaction(() => {
		database.handle.query("INSERT INTO native_session VALUES (?,?)").run(1, "codex:a");
		expect(() =>
			database.transaction(() => {
				database.handle.query("INSERT INTO native_session VALUES (?,?)").run(2, "codex:b");
				throw new Error("inner");
			}),
		).toThrow("inner");
		return database.transaction(() => count());
	});
	expect(result).toBe(1);
	expect(count()).toBe(1);
});

test("foreign keys are enforced on the writable handle", () => {
	const database = track(DeliveryDatabase.open(join(root(), "receivers.sqlite")));
	expect(() =>
		database.handle.query("INSERT INTO source VALUES (?,?,?,?)").run("no-such-receiver", "chat", "gen", "0"),
	).toThrow(/FOREIGN KEY/);
});

test("default paths follow YELLO_CONFIG_DIR", () => {
	const previous = process.env.YELLO_CONFIG_DIR;
	const directory = root();
	process.env.YELLO_CONFIG_DIR = directory;
	try {
		expect(deliveryDirectory()).toBe(join(directory, "delivery"));
		expect(databasePath()).toBe(join(directory, "delivery", "receivers.sqlite"));
		expect(DeliveryDatabase.openReadOnly()).toBeNull();
		const database = track(DeliveryDatabase.open());
		expect(existsSync(join(directory, "delivery", "receivers.sqlite"))).toBe(true);
		expect(version(database)).toBe(SCHEMA_VERSION);
	} finally {
		if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previous;
	}
});

test("the schema carries the chat routing tables and the receiver's route revision", () => {
	const database = track(DeliveryDatabase.open(join(root(), "receivers.sqlite")));
	expect(tables(database)).toEqual(expect.arrayContaining(["identity_default", "chat_route"]));
	const columns = database.handle
		.query<{ name: string; type: string; notnull: number; dflt_value: string | null }, []>(
			"PRAGMA table_info(receiver)",
		)
		.all();
	expect(columns.find((column) => column.name === "route_revision")).toMatchObject({
		type: "INTEGER",
		notnull: 1,
		dflt_value: "0",
	});
	const routeColumns = database.handle
		.query<{ name: string; pk: number }, []>("PRAGMA table_info(chat_route)")
		.all()
		.map((column) => column.name);
	expect(routeColumns).toEqual(["server_url", "identity_id", "chat_id", "receiver_id"]);
	const defaultColumns = database.handle
		.query<{ name: string }, []>("PRAGMA table_info(identity_default)")
		.all()
		.map((column) => column.name);
	expect(defaultColumns).toEqual(["server_url", "identity_id", "receiver_id"]);
});
