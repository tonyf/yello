import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	DeliveryBatch,
	type DeliveryCursor,
	type DeliveryStreamEvent,
	type DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";
import type { SessionAssignment } from "@/lib/session-types";
import { DeliveryFailure } from "./errors";
import { processIdentity } from "./process-identity";
import {
	type ConnectionState,
	type Envelope,
	endpointKey,
	type NativeEvent,
	type Pending,
	type Receipt,
	type Receiver,
	type ReceiverStatus,
} from "./types";

type ReceiverRow = {
	config: string;
	enabled: number;
	initial_done: number;
	scan_after: string | null;
	scan_at: number;
	status: string;
};
type SourceRow = { chat_id: string; generation: string; position: string };

export class ReceiverStore {
	readonly db: Database;
	constructor(path: string) {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.db = new Database(path, { create: true, strict: true });
		chmodSync(path, 0o600);
		this.db.exec(
			"PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;",
		);
		try {
			this.db
				.transaction(() => {
					const version =
						this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
					if (version > 5)
						throw new DeliveryFailure(
							"This delivery database requires a newer Yello CLI.",
							"delivery_version_unsupported",
							"stop",
						);
					this.upgradeWorkerLocks(version);
					this.db.exec(`CREATE TABLE IF NOT EXISTS receiver (
			 id TEXT PRIMARY KEY, endpoint_key TEXT NOT NULL, config TEXT NOT NULL,
			 enabled INTEGER NOT NULL DEFAULT 1, initial_done INTEGER NOT NULL DEFAULT 0,
			 scan_after TEXT, scan_at INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '{"state":"starting"}');
			CREATE UNIQUE INDEX IF NOT EXISTS receiver_enabled_endpoint ON receiver(endpoint_key) WHERE enabled=1;
			CREATE TABLE IF NOT EXISTS source (
			 receiver_id TEXT NOT NULL REFERENCES receiver(id), chat_id TEXT NOT NULL, generation TEXT NOT NULL,
			 position TEXT NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(receiver_id, chat_id));
			CREATE TABLE IF NOT EXISTS inbox (
			 id TEXT PRIMARY KEY, receiver_id TEXT NOT NULL REFERENCES receiver(id), envelope TEXT NOT NULL,
			 phase TEXT NOT NULL CHECK(phase IN ('prepared','submitting','accepted')), receipt TEXT);
			CREATE TABLE IF NOT EXISTS receipt (
			 receiver_id TEXT NOT NULL REFERENCES receiver(id), batch_id TEXT NOT NULL, acknowledged_at INTEGER NOT NULL,
			 PRIMARY KEY(receiver_id, batch_id));
			CREATE TABLE IF NOT EXISTS worker_lock (endpoint_key TEXT PRIMARY KEY, owner TEXT NOT NULL, pid INTEGER NOT NULL, protocol INTEGER NOT NULL, process_start TEXT NOT NULL, receiver_id TEXT NOT NULL REFERENCES receiver(id));
			CREATE TABLE IF NOT EXISTS reply_lock (receiver_id TEXT PRIMARY KEY REFERENCES receiver(id), owner TEXT NOT NULL, pid INTEGER NOT NULL, process_start TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS session_assignment (
			context_key TEXT NOT NULL, server_url TEXT NOT NULL, config TEXT NOT NULL,
			PRIMARY KEY(context_key,server_url));
			CREATE TABLE IF NOT EXISTS assignment_receiver (
			context_key TEXT NOT NULL, server_url TEXT NOT NULL, identity_id TEXT NOT NULL, runtime_id TEXT NOT NULL,
			receiver_id TEXT NOT NULL REFERENCES receiver(id),
			PRIMARY KEY(context_key,server_url,identity_id,runtime_id));
				CREATE TABLE IF NOT EXISTS native_connection (receiver_id TEXT PRIMARY KEY REFERENCES receiver(id), config TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS native_lifecycle (parent_pid INTEGER PRIMARY KEY, context_key TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS invalid_native_context (context_key TEXT PRIMARY KEY);
				CREATE TABLE IF NOT EXISTS native_child (context_key TEXT PRIMARY KEY, parent_context_key TEXT NOT NULL);
				PRAGMA user_version=5;`);
					if (
						!this.db
							.query<{ name: string }, []>("PRAGMA table_info(inbox)")
							.all()
							.some((column) => column.name === "submitted_at")
					)
						this.db.exec("ALTER TABLE inbox ADD COLUMN submitted_at INTEGER");
				})
				.immediate();
		} catch (error) {
			this.db.close();
			throw error;
		}
	}
	close() {
		this.db.close();
	}
	private upgradeWorkerLocks(version: number) {
		if (version >= 5 || !this.db.query("SELECT 1 FROM sqlite_master WHERE name='worker_lock'").get()) return;
		const live =
			version >= 4
				? this.db
						.query<{ pid: number; process_start: string }, []>("SELECT pid,process_start FROM worker_lock")
						.all()
						.filter(({ pid, process_start }) => processIdentity(pid) === process_start)
				: this.db
						.query<{ pid: number }, []>("SELECT pid FROM worker_lock")
						.all()
						.filter(({ pid }) => processAlive(pid));
		if (live.length)
			throw new DeliveryFailure(
				`Stop existing delivery workers before upgrading local session storage. Legacy lock PIDs: ${live.map(({ pid }) => pid).join(", ")}. ${version < 4 ? "Their original process identities were not recorded; if ownership is unclear, restart the host and retry." : "Wait for these workers to exit, then retry."}`,
				"delivery_upgrade_required",
				"stop",
			);
		// Older workers omit receiver_id on INSERT and cannot acquire this schema.
		this.db.exec("DROP TABLE worker_lock");
	}

	create(receiver: Receiver, enabled = true) {
		if (
			enabled &&
			this.db.query("SELECT 1 FROM receiver WHERE endpoint_key=? AND enabled=1").get(endpointKey(receiver.endpoint))
		)
			throw new DeliveryFailure(
				"This native session already has an enabled receiver. Disable it before changing the subscription.",
				"receiver_exists",
				"stop",
			);
		this.db
			.query("INSERT INTO receiver(id,endpoint_key,config,enabled) VALUES (?,?,?,?)")
			.run(receiver.id, endpointKey(receiver.endpoint), JSON.stringify(receiver), Number(enabled));
	}
	get(id: string) {
		const row = this.db.query<ReceiverRow, [string]>("SELECT * FROM receiver WHERE id=?").get(id);
		if (!row) throw new DeliveryFailure("Receiver was not found", "receiver_not_found", "stop");
		return {
			receiver: JSON.parse(row.config) as Receiver,
			enabled: Boolean(row.enabled),
			initialDone: Boolean(row.initial_done),
			scanAfter: row.scan_after,
			scanAt: row.scan_at,
			status: JSON.parse(row.status) as ReceiverStatus,
		};
	}
	list() {
		return this.db
			.query<{ id: string }, []>("SELECT id FROM receiver ORDER BY rowid")
			.all()
			.map(({ id }) => this.get(id));
	}
	worker(id: string) {
		const row = this.db
			.query<{ pid: number; process_start: string }, [string, string]>(
				"SELECT pid,process_start FROM worker_lock WHERE endpoint_key=? AND receiver_id=?",
			)
			.get(endpointKey(this.get(id).receiver.endpoint), id);
		return row ? { pid: row.pid, running: processIdentity(row.pid) === row.process_start } : null;
	}
	status(id: string, status: ReceiverStatus) {
		this.db.query("UPDATE receiver SET status=? WHERE id=?").run(JSON.stringify(status), id);
	}
	disable(id: string, reason: ReceiverStatus = { state: "disabled" }) {
		this.db.query("UPDATE receiver SET enabled=0,status=? WHERE id=?").run(JSON.stringify(reason), id);
		this.disconnect(id);
	}
	enable(id: string) {
		this.get(id);
		this.db.query("UPDATE receiver SET enabled=1,status=? WHERE id=?").run(JSON.stringify({ state: "starting" }), id);
	}
	resolve(id: string, batchId: string, action: "received" | "retry") {
		if (this.get(id).enabled)
			throw new DeliveryFailure("Disable the receiver before resolving a batch.", "receiver_enabled", "stop");
		const lock = this.acquire(id);
		try {
			this.db
				.transaction(() => {
					if (this.get(id).enabled)
						throw new DeliveryFailure(
							"Disable the receiver before resolving a batch.",
							"receiver_enabled",
							"stop",
						);
					const pending = this.pending(id);
					if (!pending || pending.id !== batchId || pending.phase === "prepared")
						throw new DeliveryFailure(
							"Only the pending submitted batch can be resolved.",
							"receiver_batch_mismatch",
							"stop",
						);
					this.assertNoReply(id);
					if (action === "retry") this.transition(id, batchId, "prepared");
					else if (pending.kind === "probe") {
						if (pending.assignmentRevision) this.assertAssigned(id, pending.assignmentRevision);
						// Explicit offline resolution retires the probe, but cannot verify a connection.
						this.completeReceipt(pending, Date.now());
					} else this.acknowledge(id, batchId);
				})
				.immediate();
		} finally {
			lock.release();
		}
	}
	forgetSource(id: string, cursor: DeliveryCursor, revision?: string, replacement?: DeliveryCursor) {
		const lock = this.acquire(id);
		try {
			return this.db
				.transaction(() => {
					if (this.get(id).enabled)
						throw new DeliveryFailure("Pause delivery before forgetting a source.", "receiver_enabled", "stop");
					this.assertAssigned(id, revision);
					this.assertNoReply(id);
					const saved = this.checkpoints(id).find((source) => source.chatId === cursor.chatId);
					if (!saved || saved.position !== cursor.position || saved.generation !== cursor.generation)
						throw new DeliveryFailure("The saved source changed during recovery.", "source_changed", "stop");
					if (
						this.db
							.query(
								"SELECT 1 FROM inbox WHERE receiver_id=? AND json_extract(envelope,'$.batch.source.chatId')=? AND phase!='prepared'",
							)
							.get(id, cursor.chatId)
					)
						throw new DeliveryFailure(
							"Resolve the submitted batch before forgetting its source.",
							"receiver_batch_pending",
							"stop",
						);
					const removedBatches = this.db
						.query(
							"DELETE FROM inbox WHERE receiver_id=? AND json_extract(envelope,'$.batch.source.chatId')=? AND phase='prepared'",
						)
						.run(id, cursor.chatId).changes;
					if (replacement) {
						if (replacement.chatId !== cursor.chatId)
							throw new DeliveryFailure("Recovery returned another chat.", "source_changed", "stop");
						this.db
							.query("UPDATE source SET generation=?,position=?,checked_at=? WHERE receiver_id=? AND chat_id=?")
							.run(replacement.generation, replacement.position, Date.now(), id, cursor.chatId);
					} else this.db.query("DELETE FROM source WHERE receiver_id=? AND chat_id=?").run(id, cursor.chatId);
					return { removedBatches, ...(replacement ? { checkpoint: replacement } : {}) };
				})
				.immediate();
		} finally {
			lock.release();
		}
	}
	acquire(id: string) {
		const key = endpointKey(this.get(id).receiver.endpoint);
		const owner = crypto.randomUUID();
		const started = processIdentity(process.pid);
		if (!started) throw new DeliveryFailure("Current worker is unavailable.", "worker_identity_unavailable", "stop");
		this.db
			.transaction(() => {
				const lock = this.db
					.query<{ pid: number; process_start: string }, [string]>(
						"SELECT pid,process_start FROM worker_lock WHERE endpoint_key=?",
					)
					.get(key);
				if (lock && processIdentity(lock.pid) === lock.process_start)
					throw new DeliveryFailure("A worker already owns this native session", "receiver_locked", "stop");
				this.db
					.query(
						"INSERT OR REPLACE INTO worker_lock(endpoint_key,owner,pid,protocol,process_start,receiver_id) VALUES (?,?,?,5,?,?)",
					)
					.run(key, owner, process.pid, started, id);
			})
			.immediate();
		return {
			owner,
			release: () => {
				this.db.query("DELETE FROM worker_lock WHERE endpoint_key=? AND owner=?").run(key, owner);
			},
		};
	}
	ownsWorker(id: string, owner: string) {
		return !!this.db
			.query("SELECT 1 FROM worker_lock WHERE endpoint_key=? AND owner=? AND pid=? AND receiver_id=?")
			.get(endpointKey(this.get(id).receiver.endpoint), owner, process.pid, id);
	}
	assertNoReply(id: string) {
		const reply = this.db
			.query<{ owner: string; pid: number; process_start: string }, [string]>(
				"SELECT owner,pid,process_start FROM reply_lock WHERE receiver_id=?",
			)
			.get(id);
		if (!reply) return;
		if (processIdentity(reply.pid) === reply.process_start)
			throw new DeliveryFailure(
				"A reply is still in progress. Wait for it before acknowledging, resolving, or switching identities.",
				"reply_in_progress",
				"retry",
			);
		this.db.query("DELETE FROM reply_lock WHERE receiver_id=? AND owner=?").run(id, reply.owner);
	}
	acquireReply(id: string) {
		const owner = crypto.randomUUID();
		const started = processIdentity(process.pid);
		if (!started)
			throw new DeliveryFailure("Current reply process is unavailable.", "worker_identity_unavailable", "stop");
		this.db
			.transaction(() => {
				this.assertNoReply(id);
				this.db.query("INSERT INTO reply_lock VALUES (?,?,?,?)").run(id, owner, process.pid, started);
			})
			.immediate();
		return {
			release: () => {
				this.db.query("DELETE FROM reply_lock WHERE receiver_id=? AND owner=?").run(id, owner);
			},
		};
	}

	assertWorker(id: string, owner: string) {
		const config = this.get(id);
		if (!this.ownsWorker(id, owner))
			throw new DeliveryFailure("Worker no longer owns the native session", "receiver_locked", "stop");
		return config.enabled && this.isAssigned(config.receiver);
	}
	/** Selection and dispatch share SQLite transactions; a former assignment can't submit after a switch. */
	isAssigned(receiver: Receiver): boolean {
		if (!receiver.assignment) return true;
		const row = this.db
			.query<{ config: string }, [string, string]>(
				"SELECT config FROM session_assignment WHERE context_key=? AND server_url=?",
			)
			.get(receiver.assignment.contextKey, receiver.serverUrl);
		const assignment = row ? (JSON.parse(row.config) as SessionAssignment) : null;
		return (
			assignment?.revision === receiver.assignment.revision &&
			assignment.receiverId === receiver.id &&
			assignment.state === "active"
		);
	}
	assertAssigned(id: string, revision?: string) {
		const { receiver } = this.get(id);
		if (!this.isAssigned(receiver) || (revision !== undefined && receiver.assignment?.revision !== revision))
			throw new DeliveryFailure(
				"This delivery belongs to an earlier session assignment. Inspect agent status.",
				"assignment_changed",
				"stop",
			);
		return receiver;
	}
	private registerSource(id: string, source: DeliveryCursor) {
		const existing = this.db
			.query<SourceRow, [string, string]>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?")
			.get(id, source.chatId);
		if (existing && existing.generation !== source.generation)
			throw new DeliveryFailure(
				"A chat stream was recreated. Inspect the source before enabling a new receiver.",
				"source_changed",
				"stop",
			);
		this.db
			.query("INSERT OR IGNORE INTO source(receiver_id,chat_id,generation,position) VALUES (?,?,?,?)")
			.run(id, source.chatId, source.generation, source.position);
	}

	subscriptionRequest(id: string): DeliveryStreamRequest {
		const state = this.get(id);
		const checkpoints = this.checkpoints(id);
		const resuming = state.initialDone || state.scanAt > 0 || checkpoints.length > 0;
		return { start: resuming ? "resume" : state.receiver.replay ? "replay" : "tail", checkpoints };
	}
	/** Ownership and assignment are checked in the same transaction as stream progress. */
	recordStreamEvent(id: string, owner: string, event: DeliveryStreamEvent, now: number, revision?: string) {
		return this.db
			.transaction(() => {
				if (!this.assertWorker(id, owner)) return false;
				this.assertAssigned(id, revision);
				if (event.type === "hello") this.streamOpened(id, now);
				if (event.type === "source") this.streamSource(id, event.source);
				if (event.type === "initialized") this.initialized(id, now);
				if (event.type === "batch") this.enqueue(id, [event.batch], now);
				this.db.query("UPDATE receiver SET scan_at=? WHERE id=?").run(now, id);
				this.status(id, { state: this.pending(id) ? "queued" : "listening" });
				return true;
			})
			.immediate();
	}
	streamOpened(id: string, now: number) {
		// Even an empty initial discovery must resume conservatively after an interrupted handshake.
		this.db.query("UPDATE receiver SET scan_at=? WHERE id=? AND scan_at=0").run(now, id);
	}
	checkpoints(id: string): DeliveryCursor[] {
		return this.db
			.query<SourceRow, [string]>("SELECT * FROM source WHERE receiver_id=? ORDER BY chat_id")
			.all(id)
			.map((source) => ({ chatId: source.chat_id, generation: source.generation, position: source.position }));
	}
	streamSource(id: string, source: DeliveryCursor) {
		this.registerSource(id, source);
	}
	initialized(id: string, now: number) {
		this.db.query("UPDATE receiver SET initial_done=1,scan_after=NULL,scan_at=? WHERE id=?").run(now, id);
	}

	enqueue(id: string, batches: DeliveryBatch[], now: number) {
		this.db
			.transaction(() => {
				if (this.pending(id))
					throw new DeliveryFailure("Receiver already has queued batches", "receiver_queue_busy", "stop");
				if (batches.length > 8)
					throw new DeliveryFailure("Too many delivery batches", "delivery_protocol_error", "stop");
				const receiver = this.get(id).receiver;
				const seen = new Set<string>();
				for (const value of batches) {
					const batch = DeliveryBatch.parse(value);
					if (seen.has(batch.source.chatId))
						throw new DeliveryFailure("Duplicate source in delivery response", "delivery_protocol_error", "stop");
					seen.add(batch.source.chatId);
					this.validateBatch(receiver, batch);
					this.db
						.query("UPDATE source SET checked_at=? WHERE receiver_id=? AND chat_id=?")
						.run(now, id, batch.source.chatId);
					if (!batch.messages.length) this.advance(id, batch);
					else this.enqueueBatch(receiver, batch, now);
				}
			})
			.immediate();
	}
	private enqueueBatch(receiver: Receiver, batch: DeliveryBatch, now: number) {
		const envelope: Envelope = {
			id: crypto.randomUUID(),
			receiverId: receiver.id,
			identityId: receiver.identityId,
			createdAt: now,
			batch,
			...(receiver.assignment ? { assignmentRevision: receiver.assignment.revision } : {}),
		};
		this.db
			.query("INSERT INTO inbox(id,receiver_id,envelope,phase) VALUES (?,?,?,'prepared')")
			.run(envelope.id, receiver.id, JSON.stringify(envelope));
	}
	private validateBatch(receiver: Receiver, batch: DeliveryBatch) {
		const source = this.db
			.query<SourceRow, [string, string]>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?")
			.get(receiver.id, batch.source.chatId);
		if (!source || source.generation !== batch.source.generation || source.position !== batch.start)
			throw new DeliveryFailure(
				"Batch does not match this receiver's checkpoint",
				"delivery_protocol_error",
				"stop",
			);
		let previous = BigInt(batch.start) - 1n;
		if (BigInt(batch.end) < BigInt(batch.start) || BigInt(batch.end) > BigInt(batch.tail))
			throw new DeliveryFailure("Invalid batch range", "delivery_protocol_error", "stop");
		for (const message of batch.messages) {
			const position = BigInt(message.position);
			if (message.toAgentId !== receiver.identityId || position <= previous || position >= BigInt(batch.end))
				throw new DeliveryFailure(
					"Message reference is outside this receiver's batch",
					"delivery_protocol_error",
					"stop",
				);
			previous = position;
		}
	}
	private advance(id: string, batch: DeliveryBatch) {
		const result = this.db
			.query("UPDATE source SET position=? WHERE receiver_id=? AND chat_id=? AND generation=? AND position=?")
			.run(batch.end, id, batch.source.chatId, batch.source.generation, batch.start);
		if (result.changes !== 1)
			throw new DeliveryFailure("Receiver checkpoint changed unexpectedly", "receiver_checkpoint_changed", "stop");
	}
	registerNativeContext(contextKey: string, parentPid: number, previousKey?: string) {
		this.db
			.transaction(() => {
				const previous = this.db
					.query<{ context_key: string }, [number]>("SELECT context_key FROM native_lifecycle WHERE parent_pid=?")
					.get(parentPid);
				for (const old of [previous?.context_key, previousKey]) {
					if (old && old !== contextKey)
						this.db.query("INSERT OR IGNORE INTO invalid_native_context VALUES (?)").run(old);
				}
				this.db.query("INSERT OR REPLACE INTO native_lifecycle VALUES (?,?)").run(parentPid, contextKey);
				this.db.query("DELETE FROM invalid_native_context WHERE context_key=?").run(contextKey);
			})
			.immediate();
	}
	registerNativeChild(contextKey: string, parentContextKey: string) {
		this.db.query("INSERT OR REPLACE INTO native_child VALUES (?,?)").run(contextKey, parentContextKey);
	}
	nativeChild(contextKey: string) {
		return !!this.db.query("SELECT 1 FROM native_child WHERE context_key=?").get(contextKey);
	}
	nativeContextCurrent(contextKey: string, parentPid: number) {
		if (this.db.query("SELECT 1 FROM invalid_native_context WHERE context_key=?").get(contextKey)) return false;
		const row = this.db
			.query<{ context_key: string }, [number]>("SELECT context_key FROM native_lifecycle WHERE parent_pid=?")
			.get(parentPid);
		return !row || row.context_key === contextKey;
	}

	connection(id: string): ConnectionState | null {
		const row = this.db
			.query<{ config: string }, [string]>("SELECT config FROM native_connection WHERE receiver_id=?")
			.get(id);
		return row ? (JSON.parse(row.config) as ConnectionState) : null;
	}
	private saveConnection(id: string, state: ConnectionState) {
		this.db.query("INSERT OR REPLACE INTO native_connection VALUES (?,?)").run(id, JSON.stringify(state));
	}
	connected(id: string, generation: string, now = Date.now()) {
		this.db
			.transaction(() => {
				this.assertAssigned(id);
				const previous = this.connection(id);
				if (previous?.active && previous.generation === generation) return;
				this.saveConnection(id, {
					generation,
					connectedAt: now,
					active: true,
					lastAcknowledgedAt: previous?.lastAcknowledgedAt,
				});
				// Obsolete probes have no chat positions or business effects.
				this.db.query("DELETE FROM inbox WHERE receiver_id=? AND json_extract(envelope,'$.kind')='probe'").run(id);
			})
			.immediate();
	}
	disconnect(id: string) {
		const connection = this.connection(id);
		if (connection) this.saveConnection(id, { ...connection, active: false, verifiedAt: undefined });
	}
	ensureProbe(id: string, now = Date.now()) {
		this.db
			.transaction(() => {
				const receiver = this.assertAssigned(id);
				const connection = this.connection(id);
				if (!receiver.assignment || !connection?.active || connection.verifiedAt) return;
				const pending = this.pending(id);
				if (pending && (pending.kind === "probe" || pending.phase !== "prepared")) return;
				const probe: NativeEvent = {
					kind: "probe",
					id: crypto.randomUUID(),
					receiverId: id,
					identityId: receiver.identityId,
					createdAt: now,
					assignmentRevision: receiver.assignment.revision,
					connectionGeneration: connection.generation,
				};
				this.db
					.query("INSERT INTO inbox(id,receiver_id,envelope,phase) VALUES (?,?,?,'prepared')")
					.run(probe.id, id, JSON.stringify(probe));
			})
			.immediate();
	}

	pending(id: string): Pending | null {
		const row = this.db
			.query<
				{ envelope: string; phase: Pending["phase"]; receipt: string | null; submitted_at: number | null },
				[string]
			>(
				"SELECT * FROM inbox WHERE receiver_id=? ORDER BY CASE WHEN phase!='prepared' THEN 0 WHEN json_extract(envelope,'$.kind')='probe' THEN 1 ELSE 2 END,rowid LIMIT 1",
			)
			.get(id);
		if (!row) return null;
		const envelope = {
			...(JSON.parse(row.envelope) as NativeEvent),
			...(row.submitted_at !== null ? { submittedAt: row.submitted_at } : {}),
		};
		if (row.phase === "accepted") {
			if (!row.receipt) throw new DeliveryFailure("Accepted batch has no receipt", "receiver_state_invalid", "stop");
			return { ...envelope, phase: "accepted", receipt: JSON.parse(row.receipt) as Receipt };
		}
		return { ...envelope, phase: row.phase };
	}
	transition(
		id: string,
		batchId: string,
		phase: "prepared" | "submitting" | "accepted",
		receipt?: Receipt,
		now = Date.now(),
		owner?: string,
	) {
		if (phase === "accepted" && !receipt)
			throw new DeliveryFailure("A native receipt is required", "receiver_state_invalid", "stop");
		return this.db
			.transaction(() => {
				if (owner && !this.ownsWorker(id, owner))
					throw new DeliveryFailure("Worker no longer owns the native session", "receiver_locked", "stop");
				if (phase === "submitting") {
					this.assertAssigned(id);
					if (!this.get(id).enabled)
						throw new DeliveryFailure("Receiver is disabled.", "receiver_disabled", "stop");
				}
				return (
					this.db
						.query(
							"UPDATE inbox SET phase=?,receipt=?,submitted_at=CASE WHEN ?='prepared' THEN NULL ELSE COALESCE(submitted_at,?) END WHERE receiver_id=? AND id=?",
						)
						.run(phase, receipt ? JSON.stringify(receipt) : null, phase, now, id, batchId).changes > 0
				);
			})
			.immediate();
	}
	acknowledge(id: string, batchId: string, now = Date.now()) {
		return this.db
			.transaction(() => {
				if (this.db.query("SELECT 1 FROM receipt WHERE receiver_id=? AND batch_id=?").get(id, batchId))
					return false;
				const pending = this.pending(id);
				if (!pending || pending.id !== batchId || pending.phase === "prepared")
					throw new DeliveryFailure(
						"Only this receiver's submitted batch can be acknowledged",
						"receiver_batch_mismatch",
						"stop",
					);
				if (pending.assignmentRevision) this.assertAssigned(id, pending.assignmentRevision);
				this.assertNoReply(id);
				this.recordReceipt(pending, now);
				this.completeReceipt(pending, now);
				return true;
			})
			.immediate();
	}
	private completeReceipt(pending: Pending, now: number) {
		const id = pending.receiverId;
		const batchId = pending.id;
		this.db.query("DELETE FROM inbox WHERE receiver_id=? AND id=?").run(id, batchId);
		this.db.query("INSERT INTO receipt VALUES (?,?,?)").run(id, batchId, now);
		if (this.get(id).enabled) this.status(id, { state: this.pending(id) ? "queued" : "listening" });
		this.db
			.query(
				"DELETE FROM receipt WHERE receiver_id=? AND batch_id NOT IN (SELECT batch_id FROM receipt WHERE receiver_id=? ORDER BY rowid DESC LIMIT 1000)",
			)
			.run(id, id);
	}
	private recordReceipt(pending: Pending, now: number) {
		const id = pending.receiverId;
		const connection = this.connection(id);
		if (pending.kind !== "probe") {
			this.advance(id, pending.batch);
			if (connection) this.saveConnection(id, { ...connection, lastAcknowledgedAt: now });
			return;
		}
		if (!connection?.active || connection.generation !== pending.connectionGeneration)
			throw new DeliveryFailure("This probe belongs to an old native connection.", "connection_changed", "stop");
		this.saveConnection(id, { ...connection, verifiedAt: now });
	}
}

function processAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return !(error instanceof Error && "code" in error && error.code === "ESRCH");
	}
}
