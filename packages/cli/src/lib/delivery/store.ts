import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DeliveryBatch, type DeliveryCursor, type DeliverySourcePage } from "@yellobook/server/delivery-protocol";
import { DeliveryFailure } from "./errors";
import { type Envelope, endpointKey, type Pending, type Receipt, type Receiver, type ReceiverStatus } from "./types";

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
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
			CREATE TABLE IF NOT EXISTS receiver (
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
			CREATE TABLE IF NOT EXISTS worker_lock (endpoint_key TEXT PRIMARY KEY, owner TEXT NOT NULL, pid INTEGER NOT NULL);`);
	}
	close() {
		this.db.close();
	}
	create(receiver: Receiver) {
		if (
			this.db.query("SELECT 1 FROM receiver WHERE endpoint_key=? AND enabled=1").get(endpointKey(receiver.endpoint))
		)
			throw new DeliveryFailure(
				"This native session already has an enabled receiver. Disable it before changing the subscription.",
				"receiver_exists",
				"stop",
			);
		this.db
			.query("INSERT INTO receiver(id,endpoint_key,config) VALUES (?,?,?)")
			.run(receiver.id, endpointKey(receiver.endpoint), JSON.stringify(receiver));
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
			.query<{ pid: number }, [string]>("SELECT pid FROM worker_lock WHERE endpoint_key=?")
			.get(endpointKey(this.get(id).receiver.endpoint));
		return row ? { pid: row.pid, running: processAlive(row.pid) } : null;
	}
	status(id: string, status: ReceiverStatus) {
		this.db.query("UPDATE receiver SET status=? WHERE id=?").run(JSON.stringify(status), id);
	}
	disable(id: string, reason: ReceiverStatus = { state: "disabled" }) {
		this.db.query("UPDATE receiver SET enabled=0,status=? WHERE id=?").run(JSON.stringify(reason), id);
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
			const pending = this.pending(id);
			if (!pending || pending.id !== batchId || pending.phase === "prepared")
				throw new DeliveryFailure(
					"Only the pending submitted batch can be resolved.",
					"receiver_batch_mismatch",
					"stop",
				);
			if (action === "received") this.acknowledge(id, batchId);
			else this.transition(id, batchId, "prepared");
		} finally {
			lock.release();
		}
	}
	acquire(id: string) {
		const key = endpointKey(this.get(id).receiver.endpoint);
		const owner = crypto.randomUUID();
		this.db
			.transaction(() => {
				const lock = this.db
					.query<{ pid: number }, [string]>("SELECT pid FROM worker_lock WHERE endpoint_key=?")
					.get(key);
				if (lock && processAlive(lock.pid))
					throw new DeliveryFailure("A worker already owns this native session", "receiver_locked", "stop");
				this.db
					.query("INSERT OR REPLACE INTO worker_lock(endpoint_key,owner,pid) VALUES (?,?,?)")
					.run(key, owner, process.pid);
			})
			.immediate();
		return {
			owner,
			release: () => {
				this.db.query("DELETE FROM worker_lock WHERE endpoint_key=? AND owner=?").run(key, owner);
			},
		};
	}
	assertWorker(id: string, owner: string) {
		const config = this.get(id);
		const lock = this.db
			.query<{ owner: string }, [string]>("SELECT owner FROM worker_lock WHERE endpoint_key=?")
			.get(endpointKey(config.receiver.endpoint));
		if (lock?.owner !== owner)
			throw new DeliveryFailure("Worker no longer owns the native session", "receiver_locked", "stop");
		return config.enabled;
	}
	discover(id: string, page: DeliverySourcePage, now: number) {
		this.db
			.transaction(() => {
				const state = this.get(id);
				if (page.identityId !== state.receiver.identityId || page.runtimeId !== state.receiver.runtimeId)
					throw new DeliveryFailure(
						"Discovery returned a different identity",
						"receiver_identity_changed",
						"stop",
					);
				const baseline = !state.initialDone && !state.receiver.replay;
				for (const source of page.sources) this.registerSource(id, source, baseline);
				if (page.next !== null && (page.next === state.scanAfter || !page.sources.length))
					throw new DeliveryFailure("Source pagination did not advance", "delivery_protocol_error", "stop");
				this.db
					.query(
						"UPDATE receiver SET scan_after=?,scan_at=?,initial_done=CASE WHEN ? IS NULL THEN 1 ELSE initial_done END WHERE id=?",
					)
					.run(page.next, page.next ? 0 : now, page.next, id);
			})
			.immediate();
	}
	private registerSource(id: string, source: DeliveryCursor, baseline: boolean) {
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
			.run(id, source.chatId, source.generation, baseline ? source.position : "0");
	}

	dueSources(id: string, now: number): DeliveryCursor[] {
		return this.db
			.query<SourceRow, [string, number]>(
				"SELECT * FROM source WHERE receiver_id=? AND checked_at<=? ORDER BY checked_at,chat_id LIMIT 8",
			)
			.all(id, now - 2000)
			.map((s) => ({ chatId: s.chat_id, generation: s.generation, position: s.position }));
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
					else {
						const envelope: Envelope = {
							id: crypto.randomUUID(),
							receiverId: id,
							identityId: receiver.identityId,
							createdAt: now,
							batch,
						};
						this.db
							.query("INSERT INTO inbox(id,receiver_id,envelope,phase) VALUES (?,?,?,'prepared')")
							.run(envelope.id, id, JSON.stringify(envelope));
					}
				}
			})
			.immediate();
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
	pending(id: string): Pending | null {
		const row = this.db
			.query<{ envelope: string; phase: Pending["phase"]; receipt: string | null }, [string]>(
				"SELECT * FROM inbox WHERE receiver_id=? ORDER BY CASE WHEN phase='prepared' THEN 1 ELSE 0 END,rowid LIMIT 1",
			)
			.get(id);
		if (!row) return null;
		const envelope = JSON.parse(row.envelope) as Envelope;
		if (row.phase === "accepted") {
			if (!row.receipt) throw new DeliveryFailure("Accepted batch has no receipt", "receiver_state_invalid", "stop");
			return { ...envelope, phase: "accepted", receipt: JSON.parse(row.receipt) as Receipt };
		}
		return { ...envelope, phase: row.phase };
	}
	transition(id: string, batchId: string, phase: "prepared" | "submitting" | "accepted", receipt?: Receipt) {
		if (phase === "accepted" && !receipt)
			throw new DeliveryFailure("A native receipt is required", "receiver_state_invalid", "stop");
		this.db
			.query("UPDATE inbox SET phase=?,receipt=? WHERE receiver_id=? AND id=?")
			.run(phase, receipt ? JSON.stringify(receipt) : null, id, batchId);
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
				this.advance(id, pending.batch);
				this.db.query("DELETE FROM inbox WHERE receiver_id=? AND id=?").run(id, batchId);
				this.db.query("INSERT INTO receipt VALUES (?,?,?)").run(id, batchId, now);
				this.db
					.query(
						"DELETE FROM receipt WHERE receiver_id=? AND batch_id NOT IN (SELECT batch_id FROM receipt WHERE receiver_id=? ORDER BY rowid DESC LIMIT 1000)",
					)
					.run(id, id);
				return true;
			})
			.immediate();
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
