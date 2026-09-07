import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EventRouteCredential } from "@yellobook/server/events";
import {
	type SeqNum,
	SeqNumSchema,
	type SourceDescriptor,
	SourceDescriptorSchema,
	sameSource,
} from "@yellobook/server/streams";
import { type AgentEvent, type EventScope, parseEventPage } from "@/lib/events";
import { CliError } from "@/lib/json-output";

export type DeliveryBinding = {
	version: 2;
	source: SourceDescriptor;
	replayFromSeqNum?: SeqNum;
	harness?: "codex" | "claude";
	sessionKey?: string;
	remote?: EventRouteCredential;
	disconnectedAt?: string;
	name: string;
	serverUrl: string;
	agentId: string;
	authAgentId: string;
	handle: string;
	agentName: string;
	threadId: string;
	taskTitle: string;
	cwd: string;
	socket: string;
	scope: EventScope;
	scopeTitle: string;
	enabled: boolean;
	approvedAt: string;
};

export type DeliveryBatch = {
	batchId: string;
	events: AgentEvent[];
	nextSeqNum: SeqNum;
	phase: "prepared" | "dispatching" | "accepted" | "uncertain";
	turnId?: string;
};
export type DeliveryJournal = {
	nextSeqNum: SeqNum;
	routeRegistered: boolean;
	pending: DeliveryBatch | null;
	lastWakeAt: number;
	windowStartedAt: number;
	wakeCount: number;
	lastError?: string;
};

export function bindingName(name: string) {
	if (!/^[a-z][a-z0-9-]{0,47}$/.test(name))
		throw new CliError(
			"Use a short connection name with lowercase letters, numbers, and hyphens, such as launch-review.",
			"invalid_arguments",
		);
	return name;
}

/** SQLite commits journals, destination credentials, and process leases atomically. Owner access only. */
export class DeliveryStore {
	private readonly db: Database;
	// Keep the original location so upgrades retain approved routes and checkpoints.
	constructor(directory = join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "codex")) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		chmodSync(directory, 0o700);
		const file = join(directory, "wakeups.sqlite");
		this.db = new Database(file, { create: true, strict: true });
		chmodSync(file, 0o600);
		this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
		this.db.exec(
			"CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, config TEXT NOT NULL); CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
		);
		this.db.exec(
			"CREATE TABLE IF NOT EXISTS bindings (name TEXT PRIMARY KEY, config TEXT NOT NULL, journal TEXT NOT NULL); CREATE TABLE IF NOT EXISTS leases (key TEXT PRIMARY KEY, pid INTEGER NOT NULL, token TEXT NOT NULL, processStart TEXT);",
		);
		if (
			!this.db
				.query<{ name: string }, []>("PRAGMA table_info(leases)")
				.all()
				.some((column) => column.name === "processStart")
		)
			this.db.exec("ALTER TABLE leases ADD COLUMN processStart TEXT");
	}
	hostId() {
		this.db.query("INSERT OR IGNORE INTO metadata VALUES ('host', ?)").run(crypto.randomUUID());
		const row = this.db.query<{ value: string }, []>("SELECT value FROM metadata WHERE key = 'host'").get();
		if (!row) throw new Error("Host identity unavailable");
		return row.value;
	}
	registerSession(session: Omit<LocalSession, "id" | "hostId" | "lastSeen">) {
		const id = createHash("sha256")
			.update(JSON.stringify([session.serverUrl, session.harness, session.threadId]))
			.digest("hex")
			.slice(0, 24);
		const record: LocalSession = { ...session, id, hostId: this.hostId(), lastSeen: new Date().toISOString() };
		this.db.transaction(() => {
			const old = this.sessions().find((row) => row.id === id);
			if (
				old &&
				["agentId", "authAgentId", "cwd", "sessionKey"].some(
					(key) => old[key as keyof LocalSession] !== record[key as keyof LocalSession],
				)
			) {
				for (const { config } of this.list())
					if (
						(config.harness ?? "codex") === record.harness &&
						config.threadId === record.threadId &&
						config.serverUrl === record.serverUrl
					)
						this.setEnabled(config.name, false);
			}
			this.db.query("INSERT OR REPLACE INTO sessions VALUES (?, ?)").run(id, JSON.stringify(record));
		})();
		return record;
	}
	sessions(): LocalSession[] {
		return this.db
			.query<{ config: string }, []>("SELECT config FROM sessions ORDER BY id")
			.all()
			.map((row) => JSON.parse(row.config));
	}
	assertUnique(config: DeliveryBinding) {
		if (!config.enabled) return;
		const conflict = this.list().find(
			({ config: other }) => other.name !== config.name && other.enabled && routesOverlap(other, config),
		);
		if (conflict)
			throw new CliError(
				`Pause ${conflict.config.name} before creating another route for this session or agent and scope.`,
				"route_conflict",
			);
	}
	transaction<T>(operation: () => T): T {
		return this.db.transaction(operation)();
	}
	close() {
		this.db.close();
	}
	create(config: DeliveryBinding, from?: SeqNum) {
		bindingName(config.name);
		const journal: DeliveryJournal = {
			nextSeqNum: from ?? "0",
			routeRegistered: false,
			pending: null,
			lastWakeAt: 0,
			windowStartedAt: 0,
			wakeCount: 0,
		};
		config = { ...config, replayFromSeqNum: from };
		return this.db.transaction(() => {
			this.assertUnique(config);
			try {
				this.db
					.query("INSERT INTO bindings VALUES (?, ?, ?)")
					.run(config.name, JSON.stringify(config), JSON.stringify(journal));
			} catch {
				throw new CliError(
					"That connection name is already saved or could not be written. Choose another name; existing consent and checkpoints were preserved.",
					"codex_binding_exists",
				);
			}
		})();
	}
	get(name: string): { config: DeliveryBinding; journal: DeliveryJournal } {
		const row = this.db
			.query<{ config: string; journal: string }, [string]>("SELECT config, journal FROM bindings WHERE name = ?")
			.get(bindingName(name));
		if (!row)
			throw new CliError(
				"Yello connection not found. Use yello codex status to list saved connections.",
				"codex_binding_not_found",
			);
		const config = JSON.parse(row.config) as DeliveryBinding;
		const journal = JSON.parse(row.journal) as DeliveryJournal;
		if ((config as { version: number }).version === 1)
			throw new CliError(
				"This connection uses PostgreSQL event cursors. Its journal is preserved. Migrate it explicitly before enabling source-scoped delivery.",
				"event_protocol_migration_required",
			);
		if (
			config.version !== 2 ||
			!SourceDescriptorSchema.safeParse(config.source).success ||
			config.name !== name ||
			typeof config.enabled !== "boolean" ||
			!SeqNumSchema.safeParse(journal.nextSeqNum).success ||
			typeof journal.routeRegistered !== "boolean"
		)
			throw new CliError(
				"The saved Yello connection is invalid. Its checkpoint was preserved.",
				"codex_state_invalid",
			);
		if (config.source.id !== config.scope.chatId || config.source.kind !== "chat")
			throw new CliError("The saved source does not match its approved scope.", "codex_state_invalid");
		if (journal.pending) {
			const batch = journal.pending;
			if (
				!journal.routeRegistered ||
				!batch.batchId ||
				!["prepared", "dispatching", "accepted", "uncertain"].includes(batch.phase)
			)
				throw new CliError("The saved batch is invalid. Its checkpoint was preserved.", "codex_state_invalid");
			parseEventPage({
				version: 2,
				source: config.source,
				fromSeqNum: journal.nextSeqNum,
				nextSeqNum: batch.nextSeqNum,
				events: batch.events,
				hasMore: false,
			});
		}
		return { config, journal };
	}
	list() {
		return this.scanBindings().connections;
	}
	legacyBindings() {
		return this.scanBindings().legacy;
	}
	invalidBindings() {
		return this.scanBindings().invalid;
	}
	private scanBindings() {
		const connections: Array<{ config: DeliveryBinding; journal: DeliveryJournal }> = [];
		const legacy: Array<{ name: string; config: { version: 1 }; journal: { pending?: unknown; cursor?: unknown } }> =
			[];
		const invalid: Array<{ name: string; error: string; message: string }> = [];
		const rows = this.db
			.query<{ name: string; config: string; journal: string }, []>(
				"SELECT name, config, journal FROM bindings ORDER BY name",
			)
			.all();
		for (const row of rows) {
			try {
				const config = JSON.parse(row.config);
				if (config?.version === 1) {
					const journal = JSON.parse(row.journal);
					if (!journal || typeof journal !== "object") throw new Error("Invalid legacy journal");
					legacy.push({ name: row.name, config, journal });
				} else connections.push(this.get(row.name));
			} catch (error) {
				invalid.push({
					name: row.name,
					error: error instanceof CliError ? error.code : "codex_state_invalid",
					message:
						"This route is excluded from delivery because its saved state is invalid. Its configuration and journal are preserved for repair.",
				});
			}
		}
		return { connections, legacy, invalid };
	}
	migrateLegacy(name: string, source: SourceDescriptor, from: SeqNum, replayPending: boolean) {
		SourceDescriptorSchema.parse(source);
		SeqNumSchema.parse(from);
		return this.transaction(() => {
			const row = this.db
				.query<{ config: string; journal: string }, [string]>("SELECT config, journal FROM bindings WHERE name = ?")
				.get(bindingName(name));
			if (!row || JSON.parse(row.config).version !== 1)
				throw new CliError(
					"No legacy route found. Use service enable to resume an already migrated reservation.",
					"event_protocol_migration_required",
				);
			const old = JSON.parse(row.config),
				oldJournal = JSON.parse(row.journal);
			if (source.id !== old.scope.chatId || source.kind !== "chat")
				throw new CliError("Migration source must match the original scope.", "source_generation_mismatch");
			if (oldJournal.pending && !replayPending)
				throw new CliError(
					"Resolve the legacy pending batch first, or explicitly choose --replay-pending to allow repeated work.",
					"legacy_batch_pending",
				);
			this.db.exec(
				"CREATE TABLE IF NOT EXISTS legacy_bindings (name TEXT PRIMARY KEY, config TEXT NOT NULL, journal TEXT NOT NULL, archived_at TEXT NOT NULL)",
			);
			this.db
				.query("INSERT INTO legacy_bindings VALUES (?, ?, ?, ?)")
				.run(name, row.config, row.journal, new Date().toISOString());
			const config: DeliveryBinding = { ...old, version: 2, source, replayFromSeqNum: from, enabled: false };
			const journal: DeliveryJournal = {
				nextSeqNum: from,
				routeRegistered: false,
				pending: null,
				lastWakeAt: 0,
				windowStartedAt: 0,
				wakeCount: 0,
			};
			this.db
				.query("UPDATE bindings SET config = ?, journal = ? WHERE name = ?")
				.run(JSON.stringify(config), JSON.stringify(journal), name);
			return config;
		});
	}

	finalizeRoute(name: string, source: SourceDescriptor, start: SeqNum) {
		this.transaction(() => {
			const { config, journal } = this.get(name);
			if (!sameSource(config.source, source) || !SeqNumSchema.safeParse(start).success)
				throw new CliError("Route source changed.", "event_route_destination_mismatch");
			if (journal.routeRegistered) return;
			if (journal.pending)
				throw new CliError(
					"An unfinished batch must be resolved before initializing the source.",
					"codex_state_invalid",
				);
			journal.nextSeqNum = start;
			journal.routeRegistered = true;
			this.saveJournal(name, journal);
		});
	}

	setRemote(name: string, remote: EventRouteCredential) {
		return this.transaction(() => {
			const { config } = this.get(name);
			if (config.remote) return config.remote;
			config.remote = remote;
			this.db.query("UPDATE bindings SET config = ? WHERE name = ?").run(JSON.stringify(config), name);
			return remote;
		});
	}
	markDisconnected(name: string) {
		const { config } = this.get(name);
		config.enabled = false;
		config.disconnectedAt = new Date().toISOString();
		this.db.query("UPDATE bindings SET config = ? WHERE name = ?").run(JSON.stringify(config), name);
	}
	setEnabled(name: string, enabled: boolean) {
		return this.db.transaction(() => {
			const { config } = this.get(name);
			if (enabled && !this.get(name).journal.routeRegistered)
				throw new CliError(
					"Finish reserving this route before enabling delivery.",
					"event_route_registration_required",
				);
			if (enabled && config.disconnectedAt)
				throw new CliError(
					"This route was disconnected. Create and approve a new connection.",
					"event_route_disconnected",
				);
			config.enabled = enabled;
			this.assertUnique(config);
			if (enabled) config.approvedAt = new Date().toISOString();
			this.db.query("UPDATE bindings SET config = ? WHERE name = ?").run(JSON.stringify(config), name);
			return config;
		})();
	}
	saveJournal(name: string, journal: DeliveryJournal) {
		this.db.query("UPDATE bindings SET journal = ? WHERE name = ?").run(JSON.stringify(journal), bindingName(name));
	}
	lease(config: DeliveryBinding): () => void {
		const key = createHash("sha256")
			.update(JSON.stringify([config.socket, config.threadId]))
			.digest("hex");
		return this.leaseKey(key);
	}
	/** Treat unverified live owners conservatively, including legacy leases. */
	isLeaseActive(key: string): boolean {
		const owner = this.db
			.query<{ pid: number; processStart: string | null }, [string]>(
				"SELECT pid, processStart FROM leases WHERE key = ?",
			)
			.get(key);
		if (!owner || !processAlive(owner.pid)) return false;
		const currentStart = processStartIdentity(owner.pid);
		return !owner.processStart || !currentStart || currentStart === owner.processStart;
	}
	leaseKey(key: string): () => void {
		const token = crypto.randomUUID();
		const started = processStartIdentity(process.pid);
		if (!started)
			throw new CliError(
				"Cannot verify this process identity for the delivery lease.",
				"process_identity_unavailable",
			);
		this.db.transaction(() => {
			if (this.isLeaseActive(key))
				throw new CliError(
					"A Yello wakeup bridge already owns this Codex task. Stop it before starting another.",
					"codex_bridge_running",
				);
			this.db
				.query("INSERT OR REPLACE INTO leases (key, pid, token, processStart) VALUES (?, ?, ?, ?)")
				.run(key, process.pid, token, started);
		})();
		return () => {
			this.db.query("DELETE FROM leases WHERE key = ? AND token = ?").run(key, token);
		};
	}
}

/** Combine kernel boot and start ticks on Linux; process start time on macOS. */
function processStartIdentity(pid: number): string | undefined {
	try {
		if (process.platform === "linux") {
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
			return ticks ? `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${ticks}` : undefined;
		}
		const start = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
			encoding: "utf8",
			env: { ...process.env, LC_ALL: "C" },
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		return start || undefined;
	} catch {
		return undefined;
	}
}

function processAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return !(error && typeof error === "object" && "code" in error && error.code === "ESRCH");
	}
}

export type LocalSession = {
	id: string;
	hostId: string;
	harness: "codex" | "claude";
	threadId: string;
	serverUrl: string;
	agentId: string;
	authAgentId: string;
	handle: string;
	agentName: string;
	sessionKey: string;
	cwd: string;
	lastSeen: string;
};

function routesOverlap(a: DeliveryBinding, b: DeliveryBinding) {
	if (a.socket === b.socket && a.threadId === b.threadId) return true;
	if (a.serverUrl !== b.serverUrl || a.agentId !== b.agentId) return false;
	return Boolean(a.scope.chatId === b.scope.chatId);
}
