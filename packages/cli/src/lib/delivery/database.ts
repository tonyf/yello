import { dlopen, FFIType } from "bun:ffi";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import {
	chmodSync,
	closeSync,
	existsSync,
	fchmodSync,
	mkdirSync,
	openSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ZodError } from "zod";
import { CliError } from "@/lib/json-output";
import { CLI_LIBC } from "../version";
import { OUTPUT_RESERVE_MS, SCHEMA_VERSION, TICK_BUSY_MS } from "./constants";
import { DeliveryFailure } from "./errors";

export function configDirectory() {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}
// POSIX flock operations. Nonblocking acquisition keeps retries within the operation deadline.
const LOCK_SHARED = 1;
const LOCK_EXCLUSIVE = 2;
const LOCK_NONBLOCKING = 4;
const SCHEMA = `CREATE TABLE assignment (
  context_key TEXT PRIMARY KEY,           -- one assignment per context (Decision: no per-server assignments)
  server_url TEXT NOT NULL, revision TEXT NOT NULL,
  identity_id TEXT NOT NULL, runtime_id TEXT NOT NULL, handle TEXT NOT NULL,
  preference TEXT NOT NULL CHECK (preference IN ('auto','paused','manual')),
  receiver_id TEXT,                       -- NULL iff explicit (standalone) context
  state TEXT NOT NULL CHECK (state IN ('active','transitioning')),
  transition TEXT,                        -- JSON Transition iff state='transitioning'
  updated_at INTEGER NOT NULL,
  CHECK ((state='transitioning') = (transition IS NOT NULL)));

CREATE TABLE claude_binding (
  pid INTEGER NOT NULL, process_start TEXT NOT NULL,
  context_key TEXT NOT NULL, binding_revision INTEGER NOT NULL,
  registered_by_start TEXT NOT NULL,      -- process start time of the hook that registered it
  registered_at INTEGER NOT NULL, PRIMARY KEY (pid, process_start));

CREATE TABLE receiver (
  id TEXT PRIMARY KEY, server_url TEXT NOT NULL, identity_id TEXT NOT NULL, context_key TEXT NOT NULL,
  runtime_id TEXT NOT NULL, handle TEXT NOT NULL, assignment_revision TEXT NOT NULL,
  endpoint TEXT NOT NULL, endpoint_key TEXT NOT NULL, endpoint_epoch INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  baseline_at INTEGER, start_mode TEXT NOT NULL CHECK (start_mode IN ('tail','replay')),
  route_revision INTEGER NOT NULL DEFAULT 0, next_seq INTEGER NOT NULL DEFAULT 1,
  scan_at INTEGER, failure TEXT,          -- JSON Failure or NULL
  push_stopped_epoch INTEGER,             -- epoch whose push adapter stopped
  push_unsupported INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX receiver_identity ON receiver (server_url, identity_id, context_key);
CREATE UNIQUE INDEX receiver_endpoint_enabled ON receiver (endpoint_key) WHERE enabled = 1;

CREATE TABLE source (                     -- owned checkpoints
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL, generation TEXT NOT NULL, position TEXT NOT NULL,
  PRIMARY KEY (receiver_id, chat_id));
CREATE TABLE transport_cursor (           -- unowned chats (§10.6)
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL, generation TEXT NOT NULL, position TEXT NOT NULL,
  PRIMARY KEY (receiver_id, chat_id));

CREATE TABLE inbox (
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  id TEXT NOT NULL, seq INTEGER NOT NULL,
  chat_id TEXT NOT NULL, generation TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
  digest TEXT NOT NULL,                   -- §8.3, over the immutable batch
  batch TEXT NOT NULL,                    -- JSON DeliveryBatch verbatim
  phase TEXT NOT NULL CHECK (phase IN ('queued','offered')),
  offers INTEGER NOT NULL DEFAULT 0 CHECK (offers >= 0),
  offer TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (receiver_id, id), CHECK ((phase='offered') = (offer IS NOT NULL)));
CREATE UNIQUE INDEX inbox_order ON inbox (receiver_id, seq);

CREATE TABLE receipt (
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL, chat_id TEXT NOT NULL, generation TEXT NOT NULL,
  start TEXT NOT NULL, end TEXT NOT NULL, digest TEXT NOT NULL,
  at INTEGER NOT NULL, via TEXT NOT NULL CHECK (via IN ('ack','resolve')),
  PRIMARY KEY (receiver_id, batch_id));

CREATE TABLE connection (
  receiver_id TEXT PRIMARY KEY REFERENCES receiver(id) ON DELETE CASCADE,
  generation TEXT NOT NULL, owner TEXT NOT NULL,           -- endpoint_lock.owner that created it
  endpoint_epoch INTEGER NOT NULL, assignment_revision TEXT NOT NULL, binding_revision INTEGER,
  path TEXT NOT NULL CHECK (path IN ('codex','claude')),
  active INTEGER NOT NULL CHECK (active IN (0,1)), connected_at INTEGER NOT NULL,
  probe_offers INTEGER NOT NULL DEFAULT 0, probe TEXT, verified_at INTEGER);

CREATE TABLE continuation (               -- Stop/SubagentStop chains, keyed by context (§12.5)
  context_key TEXT PRIMARY KEY, chain_id TEXT NOT NULL, blocks INTEGER NOT NULL,
  last_receiver_id TEXT NOT NULL, last_batch_id TEXT NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE endpoint_lock (
  endpoint_key TEXT PRIMARY KEY, receiver_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('worker','channel','maintenance','hook')),
  owner TEXT NOT NULL, pid INTEGER NOT NULL, process_start TEXT NOT NULL, acquired_at INTEGER NOT NULL);
CREATE TABLE reply_lock (
  receiver_id TEXT NOT NULL, batch_id TEXT NOT NULL, owner TEXT NOT NULL,
  pid INTEGER NOT NULL, process_start TEXT NOT NULL, acquired_at INTEGER NOT NULL,
  PRIMARY KEY (receiver_id, batch_id));

CREATE TABLE chat_route (
  server_url TEXT NOT NULL, identity_id TEXT NOT NULL, chat_id TEXT NOT NULL,
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  PRIMARY KEY (server_url, identity_id, chat_id));
CREATE TABLE identity_default (
  server_url TEXT NOT NULL, identity_id TEXT NOT NULL,
  receiver_id TEXT NOT NULL REFERENCES receiver(id) ON DELETE CASCADE,
  PRIMARY KEY (server_url, identity_id));
CREATE INDEX inbox_chat ON inbox(receiver_id,chat_id,seq);
CREATE INDEX receipt_history ON receipt(receiver_id,at,batch_id);
CREATE INDEX receipt_chat ON receipt(receiver_id,chat_id);
CREATE INDEX binding_context ON claude_binding(context_key);
CREATE INDEX continuation_receipt ON continuation(last_receiver_id,last_batch_id);
`;

// A release bakes its libc: a musl executable must never load glibc, and a glibc host may also carry
// musl. Source runs try the glibc soname first and fall back to musl, which covers Alpine.
const MUSL_LIBC = `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`;
const LIBC_CANDIDATES =
	process.platform === "darwin"
		? ["/usr/lib/libSystem.B.dylib"]
		: CLI_LIBC === "musl"
			? [MUSL_LIBC]
			: ["libc.so.6", MUSL_LIBC];
const FLOCK = { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } } as const;
function loadFlock() {
	let failure: unknown;
	for (const path of LIBC_CANDIDATES) {
		try {
			return dlopen(path, FLOCK);
		} catch (error) {
			failure = error;
		}
	}
	throw new DeliveryFailure(
		failure instanceof Error ? failure.message : "No libc provides flock.",
		"journal_unavailable",
		"stop",
	);
}

// Only this module owns a SQLite handle. Journal table groups receive deadline-bound statements.
export interface JournalTransaction {
	get<T>(sql: string, ...bindings: SQLQueryBindings[]): T | null;
	all<T>(sql: string, ...bindings: SQLQueryBindings[]): T[];
	run(sql: string, ...bindings: SQLQueryBindings[]): number;
}

export class DeliveryDatabase {
	private handle: Database | null = null;
	private lockFd: number | null = null;
	private closed = false;
	private empty = false;
	private initialized = false;
	private constructor(
		private readonly directory: string,
		readonly mode: "read" | "write",
	) {}

	// Ruling 1: construction is deadline-free. The first operation opens SQLite under its own deadline.
	static open({ mode, configDir = configDirectory() }: { mode: "read" | "write"; configDir?: string }) {
		return new DeliveryDatabase(join(configDir, "delivery"), mode);
	}
	private ensureOpen(deadline: number) {
		if (this.closed) throw new DeliveryFailure("The delivery journal is closed.", "journal_unavailable", "stop");
		if (this.initialized) return;

		// Windows has no native delivery, so reads see an absent journal without the POSIX lock.
		if (this.mode === "read" && process.platform === "win32") {
			this.initialized = true;
			this.empty = true;
			return;
		}
		try {
			this.lockFd = DeliveryDatabase.lock(this.directory, false, deadline);
			this.initialized = true;
			this.initialize(deadline);
		} catch (error) {
			this.close();
			throw error;
		}
	}
	private static failure(error: unknown) {
		if (error instanceof CliError) return error;
		if (error instanceof Error && "code" in error && (error.code === "SQLITE_BUSY" || error.code === "SQLITE_LOCKED"))
			return new DeliveryFailure("The delivery journal is busy.", "journal_busy", "retry");
		const unavailable =
			error instanceof ZodError ||
			error instanceof SyntaxError ||
			(error instanceof Error && ("code" in error || "errno" in error));
		return new DeliveryFailure(
			error instanceof Error ? error.message : String(error),
			unavailable ? "journal_unavailable" : "internal_error",
			"stop",
		);
	}
	private static lock(directory: string, exclusive: boolean, deadline: number) {
		// Ordinary Windows commands can import delivery without loading POSIX libraries.
		if (process.platform === "win32")
			throw new DeliveryFailure("Native delivery is unsupported on Windows.", "native_platform_unsupported", "stop");
		const locked = new DeliveryFailure(
			"The delivery journal is locked.",
			exclusive ? "receiver_locked" : "journal_busy",
			exclusive ? "stop" : "retry",
		);
		if (deadline - performance.now() <= OUTPUT_RESERVE_MS) throw locked;
		const libc = loadFlock();
		let fd: number | null = null;
		try {
			mkdirSync(directory, { recursive: true, mode: 0o700 });
			chmodSync(directory, 0o700);
			fd = openSync(join(directory, "journal.lock"), "a+", 0o600);
			fchmodSync(fd, 0o600);
			while (libc.symbols.flock(fd, (exclusive ? LOCK_EXCLUSIVE : LOCK_SHARED) | LOCK_NONBLOCKING) !== 0) {
				const remaining = deadline - performance.now() - OUTPUT_RESERVE_MS;
				if (remaining <= 0) throw locked;
				Bun.sleepSync(Math.min(TICK_BUSY_MS, remaining));
			}
			return fd;
		} catch (error) {
			if (fd !== null) closeSync(fd);
			throw error;
		} finally {
			libc.close();
		}
	}
	private initialize(deadline: number) {
		const path = join(this.directory, "journal.sqlite");
		if (existsSync(join(this.directory, "journal.reset")))
			throw new DeliveryFailure(
				"A reset was interrupted; run `yello delivery reset`",
				"journal_unavailable",
				"stop",
			);
		if (this.mode === "read" && !existsSync(path)) {
			this.empty = true;
			return;
		}
		this.handle = new Database(
			path,
			this.mode === "read" ? { readonly: true, strict: true } : { create: true, strict: true },
		);
		this.permissions();
		const version = this.statements(deadline).get<{ user_version: number }>("PRAGMA user_version")?.user_version;
		if (this.mode === "read" && version === 0) {
			this.empty = true;
			return;
		}
		if (version !== SCHEMA_VERSION && version !== 0)
			throw new DeliveryFailure(
				"Unsupported journal schema. Run `yello delivery reset` to discard it.",
				"journal_schema_unsupported",
				"stop",
			);
		if (version === 0 && this.statements(deadline).get("SELECT 1 FROM sqlite_master WHERE type='table'"))
			throw new DeliveryFailure(
				"Unsupported journal schema. Run `yello delivery reset` to discard it.",
				"journal_schema_unsupported",
				"stop",
			);
		this.statements(deadline).run("PRAGMA foreign_keys=ON");
		if (this.mode === "read") return;
		this.statements(deadline).run("PRAGMA journal_mode=WAL");
		this.statements(deadline).run("PRAGMA synchronous=FULL");
		this.transaction(deadline, (tx) => {
			const current = tx.get<{ user_version: number }>("PRAGMA user_version")?.user_version;
			if (current === SCHEMA_VERSION) return;
			if (current !== 0 || tx.get("SELECT 1 FROM sqlite_master WHERE type='table'"))
				throw new DeliveryFailure(
					"Unsupported journal schema. Run `yello delivery reset` to discard it.",
					"journal_schema_unsupported",
					"stop",
				);
			for (const statement of SCHEMA.split(";").filter((s) => s.trim())) tx.run(statement);
			tx.run(`PRAGMA user_version=${SCHEMA_VERSION}`);
		});
		this.permissions();
	}
	private permissions() {
		for (const [path, mode] of [
			[this.directory, 0o700],
			...["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.lock"].map(
				(name) => [join(this.directory, name), 0o600] as const,
			),
		] as const) {
			if (!existsSync(path)) continue;
			chmodSync(path, mode);
			if ((statSync(path).mode & 0o777) !== mode)
				throw new DeliveryFailure("Cannot secure the delivery journal.", "journal_unavailable", "stop");
		}
	}
	private before(deadline: number) {
		const timeout = Math.max(0, Math.floor(deadline - performance.now() - OUTPUT_RESERVE_MS));
		if (!timeout) throw new DeliveryFailure("The delivery journal deadline expired.", "journal_busy", "retry");
		if (this.closed) throw new DeliveryFailure("The delivery journal is closed.", "journal_unavailable", "stop");
		this.handle?.exec(`PRAGMA busy_timeout=${timeout}`);
		return this.handle;
	}
	private statements(deadline: number): JournalTransaction {
		return {
			get: <T>(sql: string, ...bindings: SQLQueryBindings[]) => {
				const db = this.before(deadline);
				return this.empty ? null : (db?.query<T, SQLQueryBindings[]>(sql).get(...bindings) ?? null);
			},
			all: <T>(sql: string, ...bindings: SQLQueryBindings[]) => {
				const db = this.before(deadline);
				return this.empty ? [] : (db?.query<T, SQLQueryBindings[]>(sql).all(...bindings) ?? []);
			},
			run: (sql: string, ...bindings: SQLQueryBindings[]) => {
				const db = this.before(deadline);
				if (!db || this.empty)
					throw new DeliveryFailure("The journal is an empty read view.", "journal_unavailable", "stop");
				return db.query(sql).run(...bindings).changes;
			},
		};
	}
	transaction<T>(deadline: number, operation: (tx: JournalTransaction) => T, access: "read" | "write" = this.mode): T {
		const tx = this.statements(deadline);
		try {
			this.ensureOpen(deadline);
			this.before(deadline);
			if (!this.empty) tx.run(access === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
			const result = operation(tx);
			if (result instanceof Promise) throw new Error("Journal transactions must be synchronous.");
			if (!this.empty) tx.run("COMMIT");
			return result;
		} catch (error) {
			// Rollback cannot wait on another writer and must run even after the operation's deadline.
			if (this.handle?.inTransaction) {
				this.handle.exec("PRAGMA busy_timeout=0");
				this.handle.exec("ROLLBACK");
			}
			throw DeliveryDatabase.failure(error);
		}
	}
	close() {
		if (this.closed) return;
		try {
			this.handle?.close();
		} finally {
			if (this.lockFd !== null) closeSync(this.lockFd);
			this.handle = null;
			this.lockFd = null;
			this.closed = true;
		}
	}
	static reset({ deadline, configDir = configDirectory() }: { deadline: number; configDir?: string }) {
		const directory = join(configDir, "delivery");
		let fd: number | null = null;
		try {
			fd = DeliveryDatabase.lock(directory, true, deadline);
			const marker = join(directory, "journal.reset");
			writeFileSync(marker, "reset\n", { mode: 0o600 });
			chmodSync(marker, 0o600);
			let discarded = false;
			for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm"]) {
				const path = join(directory, name);
				discarded ||= existsSync(path);
				rmSync(path, { force: true });
			}
			rmSync(marker);
			return { discarded };
		} catch (error) {
			throw DeliveryDatabase.failure(error);
		} finally {
			if (fd !== null) closeSync(fd);
		}
	}
}
