import {
	DeliveryBatch,
	type DeliveryCursor,
	type DeliveryStreamEvent,
	type DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";
import { readAssignment } from "./assignments";
import { MAX_BATCHES_PER_EVENT, RECEIPT_HISTORY } from "./constants";
import type { DeliveryDatabase } from "./database";
import { DeliveryFailure } from "./errors";
import { processIdentity } from "./process-identity";
import {
	type ConnectionState,
	endpointKey,
	type NativeEvent,
	type Offer,
	type Queued,
	type Receiver,
	type ReceiverStatus,
} from "./types";

type ReceiverRow = {
	config: string;
	enabled: number;
	initial_done: number;
	scan_at: number;
	status: string;
	route_revision: number;
};
type SourceRow = { chat_id: string; generation: string; position: string };
type InboxRow = {
	envelope: string;
	phase: Queued["phase"];
	offers: number;
	offered_at: number | null;
	offer: string | null;
};
type LockRow = { owner: string; pid: number; process_start: string; role: LockRole };
/**
 * Who holds an endpoint: a detached Codex `worker`, the Claude `channel` MCP server, a `setup` command
 * running initial discovery, or a `hook` doing a bounded catch-up read. Only workers are signalled to
 * stop; the others observe the disabled receiver and release the lock themselves.
 */
export type LockRole = "worker" | "channel" | "setup" | "hook";

export type ReceiverState = {
	receiver: Receiver;
	enabled: boolean;
	initialDone: boolean;
	scanAt: number;
	status: ReceiverStatus;
	/** Bumped whenever this receiver gains or loses a chat; a stream subscribed under an older value resubscribes. */
	routeRevision: number;
};
export type ChatRoute = { chatId: string; receiverId: string };

const mismatch = () =>
	new DeliveryFailure("Batch does not belong to this receiver's queue.", "receiver_batch_mismatch", "stop");

/** The durable journal for one receiver: checkpoints, the native queue, receipts, and process locks. */
export class ReceiverStore {
	constructor(readonly database: DeliveryDatabase) {}
	private get db() {
		return this.database.handle;
	}
	transaction<T>(operation: () => T) {
		return this.database.transaction(operation);
	}

	// Receivers

	create(receiver: Receiver, enabled: boolean) {
		if (enabled) this.assertEndpointFree(receiver);
		this.db
			.query("INSERT INTO receiver(id,endpoint_key,config,enabled) VALUES (?,?,?,?)")
			.run(receiver.id, endpointKey(receiver.endpoint), JSON.stringify(receiver), Number(enabled));
		// The first receiver of an identity on this machine takes every chat that is not routed elsewhere.
		this.db
			.query("INSERT OR IGNORE INTO identity_default VALUES (?,?,?)")
			.run(receiver.serverUrl, receiver.identityId, receiver.id);
	}
	/** One enabled receiver per native endpoint; the partial unique index is the last line of defence. */
	private assertEndpointFree(receiver: Receiver) {
		const other = this.db
			.query<{ id: string }, [string]>("SELECT id FROM receiver WHERE endpoint_key=? AND enabled=1")
			.get(endpointKey(receiver.endpoint));
		if (other && other.id !== receiver.id)
			throw new DeliveryFailure(
				"This native session already has an enabled receiver. Disable it before changing the subscription.",
				"receiver_exists",
				"stop",
			);
	}
	get(id: string): ReceiverState {
		const row = this.db.query<ReceiverRow, [string]>("SELECT * FROM receiver WHERE id=?").get(id);
		if (!row) throw new DeliveryFailure("Receiver was not found.", "receiver_not_found", "stop");
		return {
			receiver: JSON.parse(row.config) as Receiver,
			enabled: Boolean(row.enabled),
			initialDone: Boolean(row.initial_done),
			scanAt: row.scan_at,
			status: JSON.parse(row.status) as ReceiverStatus,
			routeRevision: row.route_revision,
		};
	}
	list() {
		return this.db
			.query<{ id: string }, []>("SELECT id FROM receiver ORDER BY rowid")
			.all()
			.map(({ id }) => this.get(id));
	}
	update(receiver: Receiver) {
		this.db
			.query("UPDATE receiver SET config=?,endpoint_key=? WHERE id=?")
			.run(JSON.stringify(receiver), endpointKey(receiver.endpoint), receiver.id);
	}
	status(id: string, status: ReceiverStatus) {
		this.db.query("UPDATE receiver SET status=? WHERE id=?").run(JSON.stringify(status), id);
	}
	enable(id: string) {
		this.assertEndpointFree(this.get(id).receiver);
		this.db.query("UPDATE receiver SET enabled=1,status=? WHERE id=?").run(JSON.stringify({ state: "starting" }), id);
	}
	disable(id: string, reason: ReceiverStatus = { state: "disabled" }) {
		this.db.query("UPDATE receiver SET enabled=0,status=? WHERE id=?").run(JSON.stringify(reason), id);
		this.disconnect(id);
	}

	// Assignment fencing: a receiver only acts while its context still selects it at the same revision.

	isAssigned(receiver: Receiver) {
		const assignment = readAssignment(this.db, receiver.assignment.contextKey, receiver.serverUrl);
		return (
			assignment?.revision === receiver.assignment.revision &&
			assignment.receiverId === receiver.id &&
			assignment.state === "active"
		);
	}
	assertAssigned(id: string, revision?: string) {
		const { receiver } = this.get(id);
		if (!this.isAssigned(receiver) || (revision !== undefined && receiver.assignment.revision !== revision))
			throw new DeliveryFailure(
				"This delivery belongs to an earlier session assignment. Inspect agent status.",
				"assignment_changed",
				"stop",
			);
		return receiver;
	}

	// Chat routing: one identity's chats can be split across its receivers on this machine.

	defaultReceiver(serverUrl: string, identityId: string) {
		return (
			this.db
				.query<{ receiver_id: string }, [string, string]>(
					"SELECT receiver_id FROM identity_default WHERE server_url=? AND identity_id=?",
				)
				.get(serverUrl, identityId)?.receiver_id ?? null
		);
	}
	/** Explicit routes for the receiver's identity, across all of its receivers. */
	routes(serverUrl: string, identityId: string): ChatRoute[] {
		return this.db
			.query<{ chat_id: string; receiver_id: string }, [string, string]>(
				"SELECT chat_id,receiver_id FROM chat_route WHERE server_url=? AND identity_id=? ORDER BY chat_id",
			)
			.all(serverUrl, identityId)
			.map((row) => ({ chatId: row.chat_id, receiverId: row.receiver_id }));
	}
	/** The receiver that handles a chat: its explicit route, else the identity's default. */
	owner(receiver: Receiver, chatId: string) {
		const route = this.db
			.query<{ receiver_id: string }, [string, string, string]>(
				"SELECT receiver_id FROM chat_route WHERE server_url=? AND identity_id=? AND chat_id=?",
			)
			.get(receiver.serverUrl, receiver.identityId, chatId);
		return route?.receiver_id ?? this.defaultReceiver(receiver.serverUrl, receiver.identityId);
	}
	owns(receiver: Receiver, chatId: string) {
		return this.owner(receiver, chatId) === receiver.id;
	}
	/**
	 * Hand one chat to another receiver of the same identity (or back to the default when `to` is null).
	 * The checkpoint and unoffered batches move in the same transaction; an offered batch blocks the move.
	 */
	routeChat(fromAny: string, chatId: string, to: string | null) {
		return this.transaction(() => {
			const { receiver } = this.get(fromAny);
			const target = to ?? this.defaultReceiver(receiver.serverUrl, receiver.identityId);
			if (!target)
				throw new DeliveryFailure("This identity has no default receiver.", "route_target_missing", "stop");
			const destination = this.get(target).receiver;
			if (destination.serverUrl !== receiver.serverUrl || destination.identityId !== receiver.identityId)
				throw new DeliveryFailure(
					"Chats can only be routed between receivers of one identity.",
					"identity_mismatch",
					"stop",
				);
			const current = this.owner(receiver, chatId);
			const moved = current && current !== target ? this.transfer(chatId, current, destination) : 0;
			if (to)
				this.db
					.query("INSERT OR REPLACE INTO chat_route VALUES (?,?,?,?)")
					.run(receiver.serverUrl, receiver.identityId, chatId, to);
			else
				this.db
					.query("DELETE FROM chat_route WHERE server_url=? AND identity_id=? AND chat_id=?")
					.run(receiver.serverUrl, receiver.identityId, chatId);
			this.bumpRoutes([current, target]);
			return { chatId, from: current, to: target, movedBatches: moved };
		});
	}
	/** Make a receiver the identity's default; chats without an explicit route follow it. */
	setDefault(id: string) {
		return this.transaction(() => {
			const { receiver } = this.get(id);
			const previous = this.defaultReceiver(receiver.serverUrl, receiver.identityId);
			if (previous === id) return { receiverId: id, movedChats: 0 };
			let movedChats = 0;
			if (previous) {
				const routed = new Set(this.routes(receiver.serverUrl, receiver.identityId).map((route) => route.chatId));
				for (const chatId of this.chatsOf(previous)) {
					if (routed.has(chatId)) continue;
					this.transfer(chatId, previous, receiver);
					movedChats++;
				}
			}
			this.db
				.query("INSERT OR REPLACE INTO identity_default VALUES (?,?,?)")
				.run(receiver.serverUrl, receiver.identityId, id);
			this.bumpRoutes([previous, id]);
			return { receiverId: id, movedChats };
		});
	}
	/** Chats a receiver currently holds journal rows for. */
	private chatsOf(id: string) {
		const sources = this.db
			.query<{ chat_id: string }, [string]>("SELECT chat_id FROM source WHERE receiver_id=?")
			.all(id);
		const queued = this.db
			.query<{ chat_id: string }, [string]>(
				"SELECT DISTINCT json_extract(envelope,'$.batch.source.chatId') AS chat_id FROM inbox WHERE receiver_id=? AND json_extract(envelope,'$.kind')='messages'",
			)
			.all(id);
		return new Set([...sources, ...queued].map((row) => row.chat_id));
	}
	private transfer(chatId: string, from: string, to: Receiver) {
		const chatFilter = "receiver_id=? AND json_extract(envelope,'$.batch.source.chatId')=?";
		if (this.db.query(`SELECT 1 FROM inbox WHERE ${chatFilter} AND phase='offered'`).get(from, chatId))
			throw new DeliveryFailure(
				"Acknowledge or resolve the offered batch before moving its chat.",
				"receiver_batch_pending",
				"stop",
			);
		this.db.query("DELETE FROM source WHERE receiver_id=? AND chat_id=?").run(to.id, chatId);
		this.db.query("UPDATE source SET receiver_id=? WHERE receiver_id=? AND chat_id=?").run(to.id, from, chatId);
		return this.db
			.query(
				`UPDATE inbox SET receiver_id=?, envelope=json_set(envelope,'$.receiverId',?,'$.assignmentRevision',?) WHERE ${chatFilter}`,
			)
			.run(to.id, to.id, to.assignment.revision, from, chatId).changes;
	}
	private bumpRoutes(ids: (string | null)[]) {
		for (const id of new Set(ids))
			if (id) this.db.query("UPDATE receiver SET route_revision=route_revision+1 WHERE id=?").run(id);
	}

	// Stream checkpoints

	checkpoints(id: string): DeliveryCursor[] {
		return this.db
			.query<SourceRow, [string]>("SELECT * FROM source WHERE receiver_id=? ORDER BY chat_id")
			.all(id)
			.map((row) => ({ chatId: row.chat_id, generation: row.generation, position: row.position }));
	}
	subscriptionRequest(id: string): DeliveryStreamRequest {
		const state = this.get(id);
		const checkpoints = this.checkpoints(id);
		const resuming = state.initialDone || state.scanAt > 0 || checkpoints.length > 0;
		return { start: resuming ? "resume" : state.receiver.replay ? "replay" : "tail", checkpoints };
	}
	/**
	 * Ownership, assignment, and routing are checked in the same transaction as stream progress. Chats routed
	 * elsewhere are skipped; a route change since the stream subscribed asks the reader to resubscribe.
	 */
	recordStreamEvent(
		id: string,
		owner: string,
		event: DeliveryStreamEvent,
		now: number,
		revision?: string,
		routeRevision?: number,
	) {
		return this.transaction(() => {
			if (!this.assertWorker(id, owner)) return false;
			const receiver = this.assertAssigned(id, revision);
			if (routeRevision !== undefined && this.get(id).routeRevision !== routeRevision)
				throw new DeliveryFailure(
					"Chat routes changed; resubscribing with the current checkpoints.",
					"routes_changed",
					"retry",
				);
			// Even an empty initial discovery must resume conservatively after an interrupted handshake.
			if (event.type === "hello")
				this.db.query("UPDATE receiver SET scan_at=? WHERE id=? AND scan_at=0").run(now, id);
			if (event.type === "source" && this.owns(receiver, event.source.chatId)) this.registerSource(id, event.source);
			if (event.type === "initialized") this.db.query("UPDATE receiver SET initial_done=1 WHERE id=?").run(id);
			if (event.type === "batch" && this.owns(receiver, event.batch.source.chatId))
				this.enqueue(id, [event.batch], now);
			this.db.query("UPDATE receiver SET scan_at=? WHERE id=?").run(now, id);
			return true;
		});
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
	/** Checkpoints advance as records are scanned; queued rows are durable, so nothing is lost before receipt. */
	enqueue(id: string, batches: DeliveryBatch[], now: number) {
		this.transaction(() => {
			if (batches.length > MAX_BATCHES_PER_EVENT)
				throw new DeliveryFailure("Too many delivery batches.", "delivery_protocol_error", "stop");
			const { receiver } = this.get(id);
			for (const value of batches) {
				const batch = DeliveryBatch.parse(value);
				this.validateBatch(receiver, batch);
				const advanced = this.db
					.query("UPDATE source SET position=? WHERE receiver_id=? AND chat_id=? AND generation=? AND position=?")
					.run(batch.end, id, batch.source.chatId, batch.source.generation, batch.start).changes;
				if (advanced !== 1)
					throw new DeliveryFailure(
						"Receiver checkpoint changed unexpectedly.",
						"receiver_checkpoint_changed",
						"stop",
					);
				if (batch.messages.length)
					this.insert({
						kind: "messages",
						id: crypto.randomUUID(),
						receiverId: id,
						identityId: receiver.identityId,
						createdAt: now,
						batch,
						assignmentRevision: receiver.assignment.revision,
					});
			}
		});
	}
	private validateBatch(receiver: Receiver, batch: DeliveryBatch) {
		const source = this.db
			.query<SourceRow, [string, string]>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?")
			.get(receiver.id, batch.source.chatId);
		if (!source || source.generation !== batch.source.generation || source.position !== batch.start)
			throw new DeliveryFailure(
				"Batch does not match this receiver's checkpoint.",
				"delivery_protocol_error",
				"stop",
			);
		if (BigInt(batch.end) < BigInt(batch.start) || BigInt(batch.end) > BigInt(batch.tail))
			throw new DeliveryFailure("Invalid batch range.", "delivery_protocol_error", "stop");
		let previous = BigInt(batch.start) - 1n;
		for (const message of batch.messages) {
			const position = BigInt(message.position);
			if (message.toAgentId !== receiver.identityId || position <= previous || position >= BigInt(batch.end))
				throw new DeliveryFailure("Message reference is outside this batch.", "delivery_protocol_error", "stop");
			previous = position;
		}
	}

	// Native queue

	private insert(event: NativeEvent) {
		this.db
			.query("INSERT INTO inbox(id,receiver_id,envelope,phase) VALUES (?,?,?,'queued')")
			.run(event.id, event.receiverId, JSON.stringify(event));
	}
	/** The one event the native session should hold next: an outstanding offer, else probes, else oldest. */
	head(id: string): Queued | null {
		const row = this.db
			.query<InboxRow, [string]>(
				`SELECT * FROM inbox WHERE receiver_id=? ORDER BY
				 CASE WHEN phase='offered' THEN 0 WHEN json_extract(envelope,'$.kind')='probe' THEN 1 ELSE 2 END, rowid LIMIT 1`,
			)
			.get(id);
		if (!row) return null;
		const event = JSON.parse(row.envelope) as NativeEvent;
		if (row.phase === "offered" && row.offer && row.offered_at !== null)
			return {
				...event,
				phase: "offered",
				offers: row.offers,
				offer: JSON.parse(row.offer),
				offeredAt: row.offered_at,
			};
		return { ...event, phase: "queued", offers: row.offers };
	}
	depth(id: string) {
		return (
			this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM inbox WHERE receiver_id=?").get(id)?.n ?? 0
		);
	}
	/** One unanswered probe per native connection proves the push path end to end. */
	ensureProbe(id: string, now: number) {
		this.transaction(() => {
			const receiver = this.assertAssigned(id);
			const connection = this.connection(id);
			if (!connection?.active || connection.verifiedAt) return;
			const head = this.head(id);
			if (head && (head.kind === "probe" || head.phase === "offered")) return;
			this.insert({
				kind: "probe",
				id: crypto.randomUUID(),
				receiverId: id,
				identityId: receiver.identityId,
				createdAt: now,
				assignmentRevision: receiver.assignment.revision,
				connectionGeneration: connection.generation,
			});
		});
	}
	/** Record a presentation. Only the head may be offered, and only while the receiver is enabled and assigned. */
	offered(id: string, batchId: string, offer: Offer, owner?: string) {
		return this.transaction(() => {
			if (owner !== undefined && !this.ownsWorker(id, owner))
				throw new DeliveryFailure("Worker no longer owns the native session.", "receiver_locked", "stop");
			this.assertAssigned(id);
			if (!this.get(id).enabled) throw new DeliveryFailure("Receiver is disabled.", "receiver_disabled", "stop");
			if (this.head(id)?.id !== batchId) return false;
			this.db
				.query("UPDATE inbox SET phase='offered',offers=offers+1,offered_at=?,offer=? WHERE receiver_id=? AND id=?")
				.run(offer.at, JSON.stringify(offer), id, batchId);
			return true;
		});
	}
	/** Make an offered event eligible for another presentation; `reset` forgets the offer count. */
	requeue(id: string, batchId: string, reset = false) {
		return (
			this.db
				.query(
					`UPDATE inbox SET phase='queued',offered_at=NULL,offer=NULL,offers=CASE WHEN ? THEN 0 ELSE offers END
					 WHERE receiver_id=? AND id=?`,
				)
				.run(Number(reset), id, batchId).changes > 0
		);
	}
	/** Explicit receipt from the native session. Repeats are idempotent. */
	acknowledge(id: string, batchId: string, now: number) {
		return this.transaction(() => {
			if (this.db.query("SELECT 1 FROM receipt WHERE receiver_id=? AND batch_id=?").get(id, batchId)) return false;
			const head = this.head(id);
			if (head?.id !== batchId || head.phase !== "offered") throw mismatch();
			this.assertAssigned(id, head.assignmentRevision);
			this.assertNoReply(id);
			if (head.kind === "probe") this.verifyConnection(id, head.connectionGeneration, now);
			this.complete(id, batchId, now);
			return true;
		});
	}
	private complete(id: string, batchId: string, now: number) {
		this.db.query("DELETE FROM inbox WHERE receiver_id=? AND id=?").run(id, batchId);
		this.db.query("INSERT INTO receipt VALUES (?,?,?)").run(id, batchId, now);
		this.db
			.query(
				`DELETE FROM receipt WHERE receiver_id=? AND batch_id NOT IN
				 (SELECT batch_id FROM receipt WHERE receiver_id=? ORDER BY rowid DESC LIMIT ?)`,
			)
			.run(id, id, RECEIPT_HISTORY);
	}
	/** Operator override for a paused receiver: treat the head as received, or present it again from scratch. */
	resolve(id: string, batchId: string, action: "received" | "retry", now: number) {
		const lock = this.acquire(id, "setup");
		try {
			this.transaction(() => {
				if (this.get(id).enabled)
					throw new DeliveryFailure("Disable the receiver before resolving a batch.", "receiver_enabled", "stop");
				const head = this.head(id);
				if (head?.id !== batchId) throw mismatch();
				this.assertNoReply(id);
				if (action === "retry") this.requeue(id, batchId, true);
				else if (head.kind === "probe")
					this.db.query("DELETE FROM inbox WHERE receiver_id=? AND id=?").run(id, batchId);
				else this.complete(id, batchId, now);
			});
		} finally {
			lock.release();
		}
	}
	/** Retire one chat's checkpoint and its unoffered batches, keeping every other checkpoint. */
	forgetSource(id: string, cursor: DeliveryCursor, revision: string, replacement?: DeliveryCursor) {
		const lock = this.acquire(id, "setup");
		try {
			return this.transaction(() => {
				if (this.get(id).enabled)
					throw new DeliveryFailure("Pause delivery before forgetting a source.", "receiver_enabled", "stop");
				this.assertAssigned(id, revision);
				this.assertNoReply(id);
				const saved = this.checkpoints(id).find((source) => source.chatId === cursor.chatId);
				if (!saved || saved.position !== cursor.position || saved.generation !== cursor.generation)
					throw new DeliveryFailure("The saved source changed during recovery.", "source_changed", "stop");
				const chatFilter = "receiver_id=? AND json_extract(envelope,'$.batch.source.chatId')=?";
				if (this.db.query(`SELECT 1 FROM inbox WHERE ${chatFilter} AND phase='offered'`).get(id, cursor.chatId))
					throw new DeliveryFailure(
						"Acknowledge or resolve the offered batch before forgetting its source.",
						"receiver_batch_pending",
						"stop",
					);
				const removedBatches = this.db
					.query(`DELETE FROM inbox WHERE ${chatFilter}`)
					.run(id, cursor.chatId).changes;
				if (replacement) {
					if (replacement.chatId !== cursor.chatId)
						throw new DeliveryFailure("Recovery returned another chat.", "source_changed", "stop");
					this.db
						.query("UPDATE source SET generation=?,position=? WHERE receiver_id=? AND chat_id=?")
						.run(replacement.generation, replacement.position, id, cursor.chatId);
				} else this.db.query("DELETE FROM source WHERE receiver_id=? AND chat_id=?").run(id, cursor.chatId);
				return { removedBatches, ...(replacement ? { checkpoint: replacement } : {}) };
			});
		} finally {
			lock.release();
		}
	}

	// Worker and reply locks. Locks name their process by PID and kernel start time, so a reused PID never counts.

	private lockRow(key: string) {
		return this.db
			.query<LockRow, [string]>("SELECT owner,pid,process_start,role FROM worker_lock WHERE endpoint_key=?")
			.get(key);
	}
	worker(id: string) {
		const row = this.db
			.query<LockRow, [string, string]>(
				"SELECT owner,pid,process_start,role FROM worker_lock WHERE endpoint_key=? AND receiver_id=?",
			)
			.get(endpointKey(this.get(id).receiver.endpoint), id);
		return row ? { pid: row.pid, role: row.role, running: processIdentity(row.pid) === row.process_start } : null;
	}
	acquire(id: string, role: LockRole = "worker") {
		const key = endpointKey(this.get(id).receiver.endpoint);
		const owner = crypto.randomUUID();
		const started = processIdentity(process.pid);
		if (!started) throw new DeliveryFailure("Current worker is unavailable.", "worker_identity_unavailable", "stop");
		this.transaction(() => {
			const lock = this.lockRow(key);
			if (lock && processIdentity(lock.pid) === lock.process_start)
				throw new DeliveryFailure("A worker already owns this native session.", "receiver_locked", "stop");
			this.db
				.query(
					"INSERT OR REPLACE INTO worker_lock(endpoint_key,owner,pid,process_start,role,receiver_id) VALUES (?,?,?,?,?,?)",
				)
				.run(key, owner, process.pid, started, role, id);
		});
		return {
			owner,
			release: () => this.db.query("DELETE FROM worker_lock WHERE endpoint_key=? AND owner=?").run(key, owner),
		};
	}
	ownsWorker(id: string, owner: string) {
		return !!this.db
			.query("SELECT 1 FROM worker_lock WHERE endpoint_key=? AND owner=? AND pid=? AND receiver_id=?")
			.get(endpointKey(this.get(id).receiver.endpoint), owner, process.pid, id);
	}
	/** Throws when ownership is lost; returns whether the receiver may still act. */
	assertWorker(id: string, owner: string) {
		const state = this.get(id);
		if (!this.ownsWorker(id, owner))
			throw new DeliveryFailure("Worker no longer owns the native session.", "receiver_locked", "stop");
		return state.enabled && this.isAssigned(state.receiver);
	}
	/** Ask a live detached worker to exit; other lock holders release on their own once the receiver is disabled. */
	stopWorker(id: string) {
		const worker = this.worker(id);
		if (!worker?.running || worker.role !== "worker" || worker.pid === process.pid) return false;
		try {
			process.kill(worker.pid, "SIGTERM");
			return true;
		} catch {
			return false;
		}
	}
	assertNoReply(id: string) {
		const reply = this.db
			.query<LockRow, [string]>("SELECT owner,pid,process_start FROM reply_lock WHERE receiver_id=?")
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
		this.transaction(() => {
			this.assertNoReply(id);
			this.db.query("INSERT INTO reply_lock VALUES (?,?,?,?)").run(id, owner, process.pid, started);
		});
		return { release: () => this.db.query("DELETE FROM reply_lock WHERE receiver_id=? AND owner=?").run(id, owner) };
	}

	// Native push connection

	connection(id: string): ConnectionState | null {
		const row = this.db
			.query<{ config: string }, [string]>("SELECT config FROM native_connection WHERE receiver_id=?")
			.get(id);
		return row ? (JSON.parse(row.config) as ConnectionState) : null;
	}
	private saveConnection(id: string, state: ConnectionState) {
		this.db.query("INSERT OR REPLACE INTO native_connection VALUES (?,?)").run(id, JSON.stringify(state));
	}
	connected(id: string, generation: string, now: number) {
		this.transaction(() => {
			this.assertAssigned(id);
			const previous = this.connection(id);
			if (previous?.active && previous.generation === generation) return;
			this.saveConnection(id, { generation, connectedAt: now, active: true });
			// Probes for earlier connections have no chat positions or business effects.
			this.db.query("DELETE FROM inbox WHERE receiver_id=? AND json_extract(envelope,'$.kind')='probe'").run(id);
		});
	}
	disconnect(id: string) {
		const connection = this.connection(id);
		if (connection?.active) this.saveConnection(id, { ...connection, active: false, verifiedAt: undefined });
	}
	private verifyConnection(id: string, generation: string, now: number) {
		const connection = this.connection(id);
		if (!connection?.active || connection.generation !== generation)
			throw new DeliveryFailure("This probe belongs to an old native connection.", "connection_changed", "stop");
		this.saveConnection(id, { ...connection, verifiedAt: now });
	}
}
