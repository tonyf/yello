import {
	type DeliveryCursor,
	type DeliveryStreamEvent,
	type DeliveryStreamRequest,
	MAX_DELIVERY_SOURCES,
} from "@yellobook/server/delivery-protocol";
import type { DeliveryDatabase, JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import * as connections from "./journal-connections";
import * as ingest from "./journal-ingest";
import * as lifecycle from "./journal-lifecycle";
import * as locks from "./journal-locks";
import * as queue from "./journal-queue";
import * as routing from "./journal-routing";
import {
	assertFences,
	assertNoReply,
	assignment,
	connection,
	inbox,
	head as queueHead,
	receiver,
	selectedHead,
	validateRecovery,
	validateSelector,
} from "./journal-state";
import { processOutcome } from "./process-identity";
import type {
	Attempt,
	BindingRow,
	ContinuationRow,
	EndpointLockRow,
	Failure,
	Fences,
	LockRole,
	ProbeReservation,
	ReceiptRow,
	ReplyLockRow,
	Reservation,
	RouteRow,
	Selector,
	Settlement,
	SourceRow,
	Transition,
} from "./types";

/** Every public operation owns exactly one transaction. Table groups never retain a handle. */
export class Journal {
	constructor(private readonly database: DeliveryDatabase) {}
	assignment(context: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => assignment(tx, context), "read");
	}
	enter(context: string, transition: Transition, deadline: number) {
		return this.database.transaction(deadline, (tx) => lifecycle.enter(tx, context, transition));
	}
	finalize(context: string, id: string, sourceRevision: string | null, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => lifecycle.finalize(tx, context, id, sourceRevision, now));
	}
	pendingDisable(context: string, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => lifecycle.pendingDisable(tx, context, now));
	}
	refreshHandle(
		context: string,
		revision: string,
		identityId: string,
		runtimeId: string,
		handle: string,
		now: number,
		deadline: number,
	) {
		return this.database.transaction(deadline, (tx) =>
			lifecycle.refreshHandle(tx, context, revision, identityId, runtimeId, handle, now),
		);
	}
	registerBinding(
		input: { pid: number; processStart: string; contextKey: string; hookStart: string },
		now: number,
		deadline: number,
	) {
		return this.database.transaction(deadline, (tx) => lifecycle.registerBinding(tx, input, now));
	}
	binding(pid: number, processStart: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) => tx.get<BindingRow>("SELECT * FROM claude_binding WHERE pid=? AND process_start=?", pid, processStart),
			"read",
		);
	}
	receiver(id: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => receiver(tx, id), "read");
	}
	ownerState(id: string, fences: Fences, deadline: number) {
		return this.database.transaction(deadline, (tx) => assertFences(tx, id, fences), "read");
	}
	acquireWorker(id: string, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) =>
			locks.acquireEndpoint(tx, id, receiver(tx, id).assignment_revision, "worker", now),
		);
	}
	restartPush(id: string, fences: Fences, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			assertFences(tx, id, fences);
			// Diagnostics can be replaced by ingestion while the push task stays stopped.
			tx.run(
				"UPDATE receiver SET endpoint_epoch=endpoint_epoch+1,push_unsupported=0,failure=CASE WHEN json_extract(failure,'$.subsystem')='push' AND json_extract(failure,'$.code')<>'receipt_overdue' THEN NULL ELSE failure END WHERE id=?",
				id,
			);
		});
	}
	head(id: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => queueHead(tx, id) ?? null, "read");
	}
	inbox(id: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => inbox(tx, id), "read");
	}
	receipts(id: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) => tx.all<ReceiptRow>("SELECT * FROM receipt WHERE receiver_id=? ORDER BY at,batch_id", id),
			"read",
		);
	}
	checkpoints(id: string, deadline: number): DeliveryStreamRequest {
		return this.database.transaction(
			deadline,
			(tx) => {
				const r = receiver(tx, id);
				const cursors = tx.all<SourceRow>(
					"SELECT * FROM source WHERE receiver_id=? UNION ALL SELECT t.* FROM transport_cursor t WHERE t.receiver_id=? AND NOT EXISTS (SELECT 1 FROM source s WHERE s.receiver_id=t.receiver_id AND s.chat_id=t.chat_id) ORDER BY chat_id",
					id,
					id,
				);
				if (cursors.length > MAX_DELIVERY_SOURCES)
					throw new DeliveryFailure(
						"Delivery has too many chat checkpoints.",
						"delivery_capacity_exceeded",
						"stop",
					);
				return {
					start: r.baseline_at === null ? r.start_mode : "resume",
					checkpoints: cursors.map((row) => ({
						chatId: row.chat_id,
						generation: row.generation,
						position: row.position,
					})),
				};
			},
			"read",
		);
	}
	record(id: string, attempt: Attempt, event: DeliveryStreamEvent, now: number, deadline: number) {
		if (event.type !== "source")
			return this.database.transaction(deadline, (tx) => ingest.record(tx, id, attempt, event, now));
		// Failed commits cannot leak staged metadata into a subsequent initialized event.
		const staged = new Map(attempt.staged);
		this.database.transaction(deadline, (tx) => ingest.record(tx, id, { ...attempt, staged }, event, now));
		attempt.staged = staged;
	}
	reconcile(id: string, attempt: Attempt, cursors: DeliveryCursor[], deadline: number) {
		return this.database.transaction(deadline, (tx) => ingest.reconcile(tx, id, attempt, cursors));
	}
	reserve(input: queue.ReserveInput, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.reserve(tx, input, now));
	}
	settle(reservation: Reservation, result: Settlement, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.settle(tx, reservation, result));
	}
	rollback(reservation: Reservation, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.settle(tx, reservation, { kind: "rejected" }));
	}
	ack(selector: Selector, now: number, deadline: number, fences?: Fences) {
		return this.database.transaction(deadline, (tx) => {
			const r = validateSelector(tx, selector);
			if (fences) assertFences(tx, selector.receiverId, fences);
			return selector.batchId.startsWith("probe-") || selector.connectionGeneration !== undefined
				? connections.ackProbe(tx, selector, r, now)
				: queue.ack(tx, selector, now);
		});
	}

	resolve(selector: Selector, owner: string, action: "received" | "retry", now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.resolve(tx, selector, owner, action, now));
	}
	continuation(context: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) => tx.get<ContinuationRow>("SELECT * FROM continuation WHERE context_key=?", context),
			"read",
		);
	}
	clearContinuation(receiverId: string, fences: Fences, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const { receiver: r } = assertFences(tx, receiverId, fences);
			queue.clearContinuation(tx, r.context_key);
		});
	}
	connect(id: string, fences: Fences, path: "codex" | "claude", now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => connections.connect(tx, id, fences, path, now));
	}
	connection(id: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => connection(tx, id), "read");
	}
	deactivate(id: string, generation: string, owner: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => connections.deactivate(tx, id, generation, owner));
	}
	reserveProbe(id: string, fences: Fences, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => connections.reserveProbe(tx, id, fences, now));
	}
	settleProbe(reservation: ProbeReservation, result: Settlement, deadline: number) {
		return this.database.transaction(deadline, (tx) => connections.settleProbe(tx, reservation, result));
	}
	acquireEndpoint(
		id: string,
		revision: string,
		...request:
			| [role: Exclude<LockRole, "channel">, now: number, deadline: number]
			| [
					role: "channel",
					now: number,
					deadline: number,
					binding: Required<Pick<Fences, "binding" | "bindingRevision">>,
			  ]
	) {
		const [role, now, deadline, binding] = request;
		return this.database.transaction(deadline, (tx) =>
			role === "channel"
				? locks.acquireEndpoint(tx, id, revision, role, now, binding)
				: locks.acquireEndpoint(tx, id, revision, role, now),
		);
	}

	releaseEndpoint(key: string, owner: string, deadline: number) {
		// Owner-token cleanup remains valid after transitions revoke every other write.
		return this.database.transaction(
			deadline,
			(tx) => tx.run("DELETE FROM endpoint_lock WHERE endpoint_key=? AND owner=?", key, owner) > 0,
		);
	}
	endpointLock(key: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) => tx.get<EndpointLockRow>("SELECT * FROM endpoint_lock WHERE endpoint_key=?", key),
			"read",
		);
	}
	acquireReply(selector: Selector, now: number, deadline: number, fences?: Fences) {
		return this.database.transaction(deadline, (tx) => locks.acquireReply(tx, selector, now, fences));
	}

	finishReply(selector: Selector, owner: string, fences: Fences, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const released = tx.run(
				"DELETE FROM reply_lock WHERE receiver_id=? AND batch_id=? AND owner=?",
				selector.receiverId,
				selector.batchId,
				owner,
			);
			if (!released) throw new DeliveryFailure("Reply ownership changed.", "owner_stale", "stop");
			validateSelector(tx, selector);
			assertFences(tx, selector.receiverId, fences);
			selectedHead(tx, selector);
		});
	}
	releaseReply(id: string, batchId: string, owner: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) =>
				tx.run("DELETE FROM reply_lock WHERE receiver_id=? AND batch_id=? AND owner=?", id, batchId, owner) > 0,
		);
	}
	validateSelector(selector: Selector, deadline: number, fences?: Fences) {
		return this.database.transaction(
			deadline,
			(tx) => {
				const r = validateSelector(tx, selector);
				if (fences) assertFences(tx, r.id, fences);
				return {
					receiver: r,
					head: selectedHead(tx, selector),
					fences: {
						...fences,
						assignmentRevision: r.assignment_revision,
						endpointEpoch: r.endpoint_epoch,
						routeRevision: r.route_revision,
					},
				};
			},
			"read",
		);
	}
	validateRecovery(selector: Selector, deadline: number) {
		return this.database.transaction(deadline, (tx) => validateRecovery(tx, selector), "read");
	}

	unsupportedPush(id: string, fences: Fences, message: string, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const { receiver: r } = assertFences(tx, id, fences);
			const failure: Failure =
				r.failure?.code === "receipt_overdue"
					? r.failure
					: {
							code: "codex_push_unsupported",
							message,
							subsystem: "push",
							endpointEpoch: r.endpoint_epoch,
							at: now,
						};
			tx.run("UPDATE receiver SET push_unsupported=1,failure=? WHERE id=?", JSON.stringify(failure), id);
		});
	}
	pushUnsupported(id: string, fences: Fences, unsupported: boolean, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			assertFences(tx, id, fences);
			tx.run("UPDATE receiver SET push_unsupported=? WHERE id=?", Number(unsupported), id);
		});
	}

	route(input: { contextKey: string; revision: string; chatId: string; to: string | null }, deadline: number) {
		return this.database.transaction(deadline, (tx) => routing.route(tx, input));
	}
	claim(contextKey: string, revision: string, chatId: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const a = assignment(tx, contextKey);
			if (!a?.receiver_id)
				throw new DeliveryFailure("Claim requires a native receiver.", "route_target_missing", "stop");
			return routing.route(tx, { contextKey, revision, chatId, to: a.receiver_id });
		});
	}
	release(contextKey: string, revision: string, chatId: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => routing.route(tx, { contextKey, revision, chatId, to: null }));
	}
	setDefault(context: string, revision: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => routing.setDefault(tx, context, revision));
	}
	routes(serverUrl: string, identityId: string, deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) => ({
				default:
					tx.get<{ receiver_id: string }>(
						"SELECT receiver_id FROM identity_default WHERE server_url=? AND identity_id=?",
						serverUrl,
						identityId,
					)?.receiver_id ?? null,
				routes: tx.all<RouteRow & { context_key: string }>(
					"SELECT c.*,r.context_key FROM chat_route c JOIN receiver r ON r.id=c.receiver_id WHERE c.server_url=? AND c.identity_id=? ORDER BY chat_id",
					serverUrl,
					identityId,
				),
			}),
			"read",
		);
	}
	failure(id: string, fences: Fences, failure: Failure, stop: boolean, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const { receiver: r } = assertFences(tx, id, fences);
			if (failure.endpointEpoch !== r.endpoint_epoch)
				throw new DeliveryFailure("Failure belongs to an old endpoint.", "owner_stale", "stop");
			if (r.failure?.code !== "receipt_overdue")
				tx.run("UPDATE receiver SET failure=? WHERE id=?", JSON.stringify(failure), id);
			if (stop && failure.subsystem === "ingest") tx.run("UPDATE receiver SET enabled=0 WHERE id=?", id);
			if (stop && failure.subsystem === "push")
				tx.run(
					"UPDATE connection SET active=0,verified_at=NULL,probe=NULL WHERE receiver_id=? AND generation=? AND owner=?",
					id,
					fences.connectionGeneration ?? null,
					fences.owner ?? null,
				);
		});
	}
	progress(id: string, fences: Fences, subsystem: "ingest" | "push", deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const { receiver: r } = assertFences(tx, id, fences);
			// Progress only retires this subsystem's current failure. Overdue belongs to its head.
			tx.run(
				`UPDATE receiver SET failure=NULL WHERE id=?
				 AND json_extract(failure,'$.subsystem')=?
				 AND json_extract(failure,'$.endpointEpoch')=?
				 AND json_extract(failure,'$.code')<>'receipt_overdue'`,
				id,
				subsystem,
				r.endpoint_epoch,
			);
		});
	}

	forgetSource(
		id: string,
		cursor: DeliveryCursor,
		replacement: DeliveryCursor | null,
		fences: Fences,
		deadline: number,
	) {
		return this.database.transaction(deadline, (tx) => this.replaceSource(tx, id, cursor, replacement, fences));
	}
	recoverSource(
		selector: Selector,
		cursor: DeliveryCursor,
		replacement: DeliveryCursor | null,
		fences: Fences,
		deadline: number,
	) {
		return this.database.transaction(deadline, (tx) => {
			const { orphaned } = validateRecovery(tx, selector);
			const result = this.replaceSource(tx, selector.receiverId, cursor, replacement, fences);
			return { ...result, orphaned };
		});
	}
	private replaceSource(
		tx: JournalTransaction,
		id: string,
		cursor: DeliveryCursor,
		replacement: DeliveryCursor | null,
		fences: Fences,
	) {
		const { receiver: r, lock } = assertFences(tx, id, fences);
		if (r.enabled)
			throw new DeliveryFailure("Disable the receiver before forgetting a source.", "receiver_enabled", "stop");
		if (lock?.role !== "maintenance")
			throw new DeliveryFailure("Source recovery requires the maintenance lock.", "receiver_locked", "stop");

		const saved = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", id, cursor.chatId);
		if (
			!saved ||
			saved.generation !== cursor.generation ||
			saved.position !== cursor.position ||
			(replacement && replacement.chatId !== cursor.chatId)
		)
			throw new DeliveryFailure("Source changed during recovery.", "source_changed", "stop");
		if (tx.get("SELECT 1 FROM inbox WHERE receiver_id=? AND chat_id=? AND phase='offered'", id, cursor.chatId))
			throw new DeliveryFailure("Source has an outstanding offer.", "receiver_batch_pending", "stop");
		assertNoReply(tx, id);
		const removed = tx.run("DELETE FROM inbox WHERE receiver_id=? AND chat_id=?", id, cursor.chatId);
		tx.run("DELETE FROM source WHERE receiver_id=? AND chat_id=?", id, cursor.chatId);
		if (replacement)
			tx.run(
				"INSERT INTO source VALUES (?,?,?,?)",
				id,
				replacement.chatId,
				replacement.generation,
				replacement.position,
			);
		return { removedBatches: removed };
	}
	statusInputs(deadline: number) {
		return this.database.transaction(
			deadline,
			(tx) =>
				tx.all<{ id: string }>("SELECT id FROM receiver ORDER BY created_at,id").map(({ id }) => {
					const r = receiver(tx, id);
					const lock = tx.get<EndpointLockRow>("SELECT * FROM endpoint_lock WHERE endpoint_key=?", r.endpoint_key);
					const depth = tx.get<{ n: number }>("SELECT count(*) AS n FROM inbox WHERE receiver_id=?", id)?.n ?? 0;
					return {
						receiver: r,
						assignment: assignment(tx, r.context_key),
						head: queueHead(tx, id),
						depth,
						connection: connection(tx, id),
						lock: lock ? { ...lock, alive: processOutcome(lock.pid, lock.process_start) } : null,
						bindings: tx.all<BindingRow>("SELECT * FROM claude_binding WHERE context_key=?", r.context_key),
						sources: tx.all<SourceRow>("SELECT * FROM source WHERE receiver_id=? ORDER BY chat_id", id),
						transportCursors: tx.all<SourceRow>(
							"SELECT * FROM transport_cursor WHERE receiver_id=? ORDER BY chat_id",
							id,
						),
						replyLocks: tx.all<ReplyLockRow>("SELECT * FROM reply_lock WHERE receiver_id=?", id),
					};
				}),
			"read",
		);
	}
}
