import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { SCHEMA_VERSION } from "./constants";
import { DeliveryFailure } from "./errors";

export function configDirectory() {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}
export function deliveryDirectory() {
	return join(configDirectory(), "delivery");
}
export function databasePath() {
	return join(deliveryDirectory(), "receivers.sqlite");
}

const SCHEMA = `
CREATE TABLE receiver (
  id TEXT PRIMARY KEY, endpoint_key TEXT NOT NULL, config TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, initial_done INTEGER NOT NULL DEFAULT 0,
  scan_at INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '{"state":"starting"}',
  route_revision INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX receiver_enabled_endpoint ON receiver(endpoint_key) WHERE enabled=1;
CREATE TABLE source (
  receiver_id TEXT NOT NULL REFERENCES receiver(id), chat_id TEXT NOT NULL,
  generation TEXT NOT NULL, position TEXT NOT NULL, PRIMARY KEY(receiver_id, chat_id));
CREATE TABLE inbox (
  id TEXT PRIMARY KEY, receiver_id TEXT NOT NULL REFERENCES receiver(id), envelope TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('queued','offered')), offers INTEGER NOT NULL DEFAULT 0,
  offered_at INTEGER, offer TEXT);
CREATE TABLE receipt (
  receiver_id TEXT NOT NULL REFERENCES receiver(id), batch_id TEXT NOT NULL,
  acknowledged_at INTEGER NOT NULL, PRIMARY KEY(receiver_id, batch_id));
CREATE TABLE worker_lock (
  endpoint_key TEXT PRIMARY KEY, owner TEXT NOT NULL, pid INTEGER NOT NULL, process_start TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('worker','channel','setup','hook')), receiver_id TEXT NOT NULL REFERENCES receiver(id));
CREATE TABLE reply_lock (
  receiver_id TEXT PRIMARY KEY REFERENCES receiver(id), owner TEXT NOT NULL,
  pid INTEGER NOT NULL, process_start TEXT NOT NULL);
CREATE TABLE native_connection (receiver_id TEXT PRIMARY KEY REFERENCES receiver(id), config TEXT NOT NULL);
CREATE TABLE identity_default (
  server_url TEXT NOT NULL, identity_id TEXT NOT NULL, receiver_id TEXT NOT NULL REFERENCES receiver(id),
  PRIMARY KEY(server_url, identity_id));
CREATE TABLE chat_route (
  server_url TEXT NOT NULL, identity_id TEXT NOT NULL, chat_id TEXT NOT NULL,
  receiver_id TEXT NOT NULL REFERENCES receiver(id), PRIMARY KEY(server_url, identity_id, chat_id));
CREATE TABLE session_assignment (
  context_key TEXT NOT NULL, server_url TEXT NOT NULL, config TEXT NOT NULL, PRIMARY KEY(context_key, server_url));
CREATE TABLE assignment_receiver (
  context_key TEXT NOT NULL, server_url TEXT NOT NULL, identity_id TEXT NOT NULL,
  receiver_id TEXT NOT NULL REFERENCES receiver(id), PRIMARY KEY(context_key, server_url, identity_id));
CREATE TABLE native_session (harness_pid INTEGER PRIMARY KEY, context_key TEXT NOT NULL);
PRAGMA user_version=${SCHEMA_VERSION};`;

/**
 * Owns the SQLite handle and the schema. Stores are method groupings over it and never
 * expose the handle. A fresh file gets the schema once; any other version is refused.
 */
export class DeliveryDatabase {
	readonly handle: Database;
	private constructor(
		path: string,
		readonly readonly: boolean,
	) {
		this.handle = new Database(path, readonly ? { readonly: true, strict: true } : { create: true, strict: true });
	}

	static open(path = databasePath()) {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		const database = new DeliveryDatabase(path, false);
		try {
			chmodSync(path, 0o600);
			database.handle.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
			database.handle.exec("PRAGMA foreign_keys=ON;");
			database.prepareSchema();
			return database;
		} catch (error) {
			database.handle.close();
			throw error;
		}
	}

	/** Read-only view for commands that only consult assignments; never writes, so it never creates the file. */
	static openReadOnly(path = databasePath()) {
		if (!existsSync(path)) return null;
		const database = new DeliveryDatabase(path, true);
		try {
			database.handle.exec("PRAGMA busy_timeout=5000;");
			database.assertVersion(database.version());
			return database;
		} catch (error) {
			database.handle.close();
			throw error;
		}
	}

	private version() {
		return this.handle.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
	}
	private assertVersion(version: number) {
		if (version === SCHEMA_VERSION) return;
		const empty = version === 0 && !this.handle.query("SELECT 1 FROM sqlite_master WHERE type='table'").get();
		if (!empty)
			throw new DeliveryFailure(
				"This delivery database uses an unsupported schema. Use a fresh YELLO_CONFIG_DIR and authorize your identities again.",
				"delivery_version_unsupported",
				"stop",
			);
	}
	private prepareSchema() {
		if (this.version() === SCHEMA_VERSION) return;
		this.transaction(() => {
			this.assertVersion(this.version());
			if (this.version() !== SCHEMA_VERSION) this.handle.exec(SCHEMA);
		});
	}

	/** Every multi-statement operation runs as one immediate transaction; nesting becomes a savepoint. */
	transaction<T>(operation: () => T): T {
		return this.handle.transaction(operation).immediate();
	}
	close() {
		this.handle.close();
	}
}
