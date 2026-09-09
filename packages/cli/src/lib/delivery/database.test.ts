import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTPUT_RESERVE_MS, SCHEMA_VERSION } from "./constants";
import { DeliveryDatabase } from "./database";
import { fixture as journalFixture } from "./fixtures/journal";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function fixture() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-v3-db-"));
	cleanups.push(() => rmSync(configDir, { recursive: true, force: true }));
	const db = DeliveryDatabase.open({ mode: "write", configDir });
	db.transaction(deadline(), () => null);
	cleanups.push(() => db.close());
	return { configDir, db, path: join(configDir, "delivery", "journal.sqlite") };
}
const deadline = () => performance.now() + 5000;

test("schema 8 has exactly the specified tables, constraints, WAL and secure permissions", () => {
	const { db, path } = fixture();
	db.transaction(deadline(), (tx) => {
		expect(tx.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
		expect(
			tx.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((r) => r.name),
		).toEqual([
			"assignment",
			"chat_route",
			"claude_binding",
			"connection",
			"continuation",
			"endpoint_lock",
			"identity_default",
			"inbox",
			"receipt",
			"receiver",
			"reply_lock",
			"source",
			"transport_cursor",
		]);
		expect(tx.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys).toBe(1);
		expect(tx.get<{ synchronous: number }>("PRAGMA synchronous")?.synchronous).toBe(2);
		expect(tx.get<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode).toBe("wal");
	});
	expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
	for (const suffix of ["", "-wal", "-shm"]) expect(statSync(path + suffix).mode & 0o777).toBe(0o600);
	expect(() =>
		db.transaction(deadline(), (tx) => tx.run("INSERT INTO source VALUES ('absent','chat','gen','0')")),
	).toThrow();
});

test.each([1, 7, 9])("schema refusal preserves unsupported version %s", (version) => {
	const f = fixture();
	f.db.close();
	const raw = new Database(f.path);
	raw.exec(`PRAGMA user_version=${version}`);
	raw.close();
	for (const mode of ["read", "write"] as const)
		expect(() => DeliveryDatabase.open({ mode, configDir: f.configDir }).transaction(deadline(), () => null)).toThrow(
			expect.objectContaining({ code: "journal_schema_unsupported" }),
		);
	const check = new Database(f.path);
	expect(check.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(version);
	check.close();
});

test("unversioned populated write journal is refused and version-zero read is an empty view", () => {
	const f = fixture();
	f.db.close();
	const raw = new Database(f.path);
	raw.exec("PRAGMA user_version=0");
	raw.close();
	expect(() =>
		DeliveryDatabase.open({ mode: "write", configDir: f.configDir }).transaction(deadline(), () => null),
	).toThrow(expect.objectContaining({ code: "journal_schema_unsupported" }));
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	read.transaction(deadline(), () => null);
	expect(read.transaction(deadline(), (tx) => tx.all("SELECT * FROM receiver"))).toEqual([]);
	read.close();
});

test("read-only open with no file is empty and never creates SQLite", () => {
	const f = fixture();
	f.db.close();
	DeliveryDatabase.reset({ configDir: f.configDir, deadline: deadline() });
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	read.transaction(deadline(), () => null);
	expect(read.transaction(deadline(), (tx) => tx.all("SELECT * FROM assignment"))).toEqual([]);
	expect(existsSync(f.path)).toBe(false);
	read.close();
});

test("Windows reads a populated journal as absent without the POSIX lock and refuses writes", async () => {
	const f = fixture();
	f.db.close();
	// The platform is simulated in a child so the stub cannot leak into later tests.
	const preload = join(f.configDir, "win32.ts");
	writeFileSync(
		preload,
		`await import(${JSON.stringify(join(import.meta.dir, "process-identity.ts"))}); Object.defineProperty(process, "platform", { value: "win32" });`,
	);
	const script = join(f.configDir, "probe.ts");
	writeFileSync(
		script,
		`import { DeliveryDatabase } from ${JSON.stringify(join(import.meta.dir, "database.ts"))};
const configDir = ${JSON.stringify(f.configDir)};
const read = DeliveryDatabase.open({ mode: "read", configDir });
const rows = read.transaction(performance.now() + 5000, (tx) => tx.all("SELECT * FROM assignment"));
read.close();
let code = "none";
try {
	DeliveryDatabase.open({ mode: "write", configDir }).transaction(performance.now() + 5000, () => null);
} catch (error) {
	code = (error as { code?: string }).code ?? "unknown";
}
console.log(JSON.stringify({ rows, code }));
`,
	);
	const child = Bun.spawn([process.execPath, "--preload", preload, script], { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	expect(exitCode, stderr).toBe(0);
	expect(JSON.parse(stdout)).toEqual({ rows: [], code: "native_platform_unsupported" });
	expect(stderr).not.toContain("libc");
});

test("read-only handle refuses writes, and failed transactions roll back", () => {
	const f = fixture();
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	read.transaction(deadline(), () => null);
	expect(() => read.transaction(deadline(), (tx) => tx.run("DELETE FROM receiver"))).toThrow();
	read.close();
	expect(() =>
		f.db.transaction(deadline(), (tx) => {
			tx.run("INSERT INTO continuation VALUES ('context','chain',1,'r','b',0)");
			throw new Error("abort");
		}),
	).toThrow();
	expect(f.db.transaction(deadline(), (tx) => tx.all("SELECT * FROM continuation"))).toEqual([]);
});

test("permissions are corrected on reopen", () => {
	const f = fixture();
	f.db.close();
	chmodSync(f.path, 0o666);
	chmodSync(join(f.path, ".."), 0o777);
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	read.transaction(deadline(), () => null);
	expect(statSync(f.path).mode & 0o777).toBe(0o600);
	expect(statSync(join(f.path, "..")).mode & 0o777).toBe(0o700);
	read.close();
});

test("deadline-bounded busy_timeout is recomputed before every statement and operation", () => {
	const { db } = fixture();
	const end = performance.now() + OUTPUT_RESERVE_MS + 400;
	db.transaction(end, (tx) => {
		const first = tx.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout ?? 0;
		Bun.sleepSync(80);
		const second = tx.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout ?? 0;
		expect(second).toBeLessThan(first - 50);
	});
	expect(() => db.transaction(performance.now() + OUTPUT_RESERVE_MS, () => null)).toThrow(
		expect.objectContaining({ code: "journal_busy" }),
	);
	expect(
		db.transaction(deadline(), (tx) => tx.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout),
	).toBeGreaterThan(1000);
});

test("a held SQLite writer respects the calling operation deadline", () => {
	const f = fixture();
	const writer = new Database(f.path);
	writer.exec("BEGIN IMMEDIATE");
	const start = performance.now();
	try {
		expect(() => f.db.transaction(start + OUTPUT_RESERVE_MS + 150, () => null)).toThrow(
			expect.objectContaining({ code: "journal_busy" }),
		);
	} finally {
		writer.exec("ROLLBACK");
		writer.close();
	}
	expect(performance.now() - start).toBeLessThan(1000);
});

test("interrupted reset marker refuses opens and the next reset removes files without interpreting schema", () => {
	const f = fixture();
	f.db.close();
	writeFileSync(join(f.path, "..", "journal.reset"), "interrupted");
	writeFileSync(f.path, "not SQLite");
	expect(() =>
		DeliveryDatabase.open({ mode: "read", configDir: f.configDir }).transaction(deadline(), () => null),
	).toThrow("A reset was interrupted; run `yello delivery reset`");
	expect(DeliveryDatabase.reset({ configDir: f.configDir, deadline: deadline() })).toEqual({ discarded: true });
	for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.reset"])
		expect(existsSync(join(f.path, "..", name))).toBe(false);
	expect(existsSync(join(f.path, "..", "journal.lock"))).toBe(true);
});

test("shared flock lives until close and blocks reset across two real processes", async () => {
	const f = fixture();
	const script = `import {DeliveryDatabase} from ${JSON.stringify(join(import.meta.dir, "database.ts"))}; try {DeliveryDatabase.reset({configDir:process.argv[1],deadline:performance.now()+750});process.exit(2)} catch(e) {console.log(e.code)}`;
	const child = Bun.spawn([process.execPath, "-e", script, f.configDir], { stdout: "pipe", stderr: "pipe" });
	expect(await new Response(child.stdout).text()).toContain("receiver_locked");
	expect(await child.exited).toBe(0);
	expect(existsSync(f.path)).toBe(true);
	f.db.close();
	expect(DeliveryDatabase.reset({ configDir: f.configDir, deadline: deadline() })).toEqual({ discarded: true });
});

test("exclusive flock blocks new opens across two real processes", async () => {
	const f = fixture();
	f.db.close();
	const script = `import {dlopen,FFIType} from 'bun:ffi';import {openSync,closeSync} from 'node:fs'; const lib=dlopen(process.platform==='darwin'?'/usr/lib/libSystem.B.dylib':'libc.so.6',{flock:{args:[FFIType.i32,FFIType.i32],returns:FFIType.i32}});const fd=openSync(process.argv[1],'a+');lib.symbols.flock(fd,2);console.log('locked');setTimeout(()=>{closeSync(fd)},900);`;
	const child = Bun.spawn([process.execPath, "-e", script, join(f.path, "..", "journal.lock")], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const reader = child.stdout.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("locked");
	const start = performance.now();
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	read.transaction(deadline(), () => null);
	expect(performance.now() - start).toBeGreaterThan(500);
	read.close();
	expect(await child.exited).toBe(0);
});

test("deadline-free construction defers filesystem and SQLite work to the first operation deadline", () => {
	const configDir = mkdtempSync(join(tmpdir(), "yello-first-deadline-"));
	cleanups.push(() => rmSync(configDir, { recursive: true, force: true }));
	const db = DeliveryDatabase.open({ mode: "write", configDir });
	expect(existsSync(join(configDir, "delivery"))).toBe(false);
	expect(() => db.transaction(performance.now() + OUTPUT_RESERVE_MS, () => null)).toThrow(
		expect.objectContaining({ code: "journal_busy" }),
	);
	expect(existsSync(join(configDir, "delivery", "journal.sqlite"))).toBe(false);
	db.close();
});

test("unclassified callback exceptions are internal_error without matching their message", () => {
	const { db } = fixture();
	expect(() =>
		db.transaction(deadline(), () => {
			throw new Error("SQLITE_BUSY permissions corruption");
		}),
	).toThrow(expect.objectContaining({ code: "internal_error" }));
});

test("reset classifies maintenance lock acquisition permission failures", () => {
	const f = fixture();
	f.db.close();
	rmSync(join(f.configDir, "delivery"), { recursive: true });
	chmodSync(f.configDir, 0o500);
	try {
		expect(() => DeliveryDatabase.reset({ configDir: f.configDir, deadline: deadline() })).toThrow(
			expect.objectContaining({ code: "journal_unavailable" }),
		);
	} finally {
		chmodSync(f.configDir, 0o700);
	}
});
test("deadline expiry after a write rolls back all transaction changes", () => {
	const { database, raw } = journalFixture();
	expect(() =>
		database.transaction(performance.now() + OUTPUT_RESERVE_MS + 50, (tx) => {
			tx.run("INSERT INTO continuation VALUES ('context','chain',1,'receiver','batch',1)");
			Bun.sleepSync(80);
		}),
	).toThrow(expect.objectContaining({ code: "journal_busy" }));
	expect(raw.query("SELECT * FROM continuation").all()).toEqual([]);
});

test("amended indexes support history, chat transfers and binding/continuation lookups", () => {
	const { raw } = journalFixture();
	const queries = [
		["inbox_chat", "SELECT * FROM inbox WHERE receiver_id='r' AND chat_id='chat' ORDER BY seq"],
		["receipt_history", "SELECT batch_id FROM receipt WHERE receiver_id='r' ORDER BY at DESC,batch_id DESC"],
		["receipt_chat", "SELECT * FROM receipt WHERE receiver_id='r' AND chat_id='chat'"],
		["binding_context", "SELECT * FROM claude_binding WHERE context_key='context'"],
		["continuation_receipt", "SELECT 1 FROM continuation WHERE last_receiver_id='r' AND last_batch_id='b'"],
	];
	for (const [index, query] of queries) {
		const plan = raw
			.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${query}`)
			.all()
			.map((row) => row.detail)
			.join(" ");
		expect(plan).toContain(index ?? "");
		expect(plan).not.toContain("TEMP B-TREE");
	}
});
