import { randomBytes } from "node:crypto";
import {
	type DeliveryCursor,
	type DeliveryStreamEvent,
	type DeliveryStreamRequest,
	MAX_DELIVERY_SOURCES,
} from "@yellobook/server/delivery-protocol";
import { ID_BYTES, MAX_OFFERS, REOFFER_MS } from "./constants";
import type { DeliveryDatabase, JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import * as ingest from "./journal-ingest";
import * as lifecycle from "./journal-lifecycle";
import * as queue from "./journal-queue";
import * as routing from "./journal-routing";
import {
	assertBinding,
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
import { processIdentity, processOutcome } from "./process-identity";
import type {
	ActionFences,
	Attempt,
	BindingFences,
	BindingRow,
	ConnectionRow,
	ContinuationRow,
	EndpointLockRow,
	Failure,
	Fences,
	LockRole,
	Offer,
	ProbeReservation,
	ReceiptRow,
	ReceiverRow,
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
		return this.database.transaction(deadline, (tx) => {
			const r = receiver(tx, id);
			return this.acquireEndpointIn(tx, r, r.assignment_revision, "worker", now);
		});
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
	reconcile(id: string, fences: Fences & { owner: string }, cursors: DeliveryCursor[], deadline: number) {
		return this.database.transaction(deadline, (tx) => ingest.reconcile(tx, id, fences, cursors));
	}
	reserve(input: queue.ReserveInput, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.reserve(tx, input, now));
	}
	settle(reservation: Reservation, result: Settlement, deadline: number) {
		return this.database.transaction(deadline, (tx) => queue.settle(tx, reservation, result));
	}
	ack(selector: Selector, now: number, deadline: number, fences?: ActionFences) {
		return this.database.transaction(deadline, (tx) => {
			const r = validateSelector(tx, selector);
			if (fences)
				assertFences(tx, r.id, {
					assignmentRevision: r.assignment_revision,
					endpointEpoch: r.endpoint_epoch,
					routeRevision: r.route_revision,
					...fences,
				});
			// Message receipts do not inherit probe verification requirements.
			if (!selector.batchId.startsWith("probe-") && selector.connectionGeneration === undefined)
				return queue.ack(tx, selector, now);

			const { receiverId, batchId, connectionGeneration } = selector;
			if (!connectionGeneration || batchId !== `probe-${connectionGeneration}`)
				throw new DeliveryFailure("Probe id does not match its connection.", "batch_mismatch", "stop");
			const c = connection(tx, receiverId);
			if (
				!c?.active ||
				c.generation !== connectionGeneration ||
				c.assignment_revision !== r.assignment_revision ||
				c.endpoint_epoch !== r.endpoint_epoch
			)
				throw new DeliveryFailure("Probe connection changed.", "batch_unknown", "stop");
			const lock = tx.get<EndpointLockRow>(
				"SELECT * FROM endpoint_lock WHERE endpoint_key=? AND receiver_id=? AND owner=?",
				r.endpoint_key,
				receiverId,
				c.owner,
			);
			return this.completeProbe(tx, c, lock, now);
		});
	}

	private completeProbe(tx: JournalTransaction, c: ConnectionRow, lock: EndpointLockRow | null, now: number) {
		const receiverId = c.receiver_id,
			batchId = `probe-${c.generation}`;
		if (!lock || processOutcome(lock.pid, lock.process_start) === "dead")
			throw new DeliveryFailure("Probe owner changed.", "owner_stale", "stop");

		if (c.verified_at !== null) return { batchId, advanced: false };
		if (!c.probe) throw new DeliveryFailure("Probe has not been offered.", "batch_not_offered", "stop");
		tx.run("UPDATE connection SET verified_at=?,probe=NULL WHERE receiver_id=?", now, receiverId);
		return { batchId, advanced: true };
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
		return this.database.transaction(deadline, (tx) => {
			const { receiver: r } = assertFences(tx, id, fences);
			if (!fences.owner) throw new DeliveryFailure("Connection requires an endpoint owner.", "owner_stale", "stop");
			const generation = randomBytes(ID_BYTES).toString("hex");
			tx.run(
				"INSERT INTO connection VALUES (?,?,?,?,?,?,?,1,?,0,NULL,NULL) ON CONFLICT(receiver_id) DO UPDATE SET generation=excluded.generation,owner=excluded.owner,endpoint_epoch=excluded.endpoint_epoch,assignment_revision=excluded.assignment_revision,binding_revision=excluded.binding_revision,path=excluded.path,active=1,connected_at=excluded.connected_at,probe_offers=0,probe=NULL,verified_at=NULL",
				id,
				generation,
				fences.owner,
				fences.endpointEpoch,
				fences.assignmentRevision,
				fences.bindingRevision ?? null,
				path,
				now,
			);
			// Adapter reconnection can only retire a push failure from this endpoint lifetime.
			tx.run(
				`UPDATE receiver SET failure=NULL WHERE id=?
		 AND json_extract(failure,'$.subsystem')='push'
		 AND json_extract(failure,'$.endpointEpoch')=?
		 AND json_extract(failure,'$.code')<>'receipt_overdue'`,
				id,
				r.endpoint_epoch,
			);
			return connection(tx, id);
		});
	}
	connection(id: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => connection(tx, id), "read");
	}
	deactivate(id: string, generation: string, owner: string, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			return (
				tx.run(
					"UPDATE connection SET active=0,verified_at=NULL,probe=NULL WHERE receiver_id=? AND generation=? AND owner=?",
					id,
					generation,
					owner,
				) > 0
			);
		});
	}
	reserveProbe(id: string, fences: Fences, now: number, deadline: number) {
		return this.database.transaction(deadline, (tx): ProbeReservation | null => {
			const { receiver: r, connection: c } = assertFences(tx, id, fences);
			if (!r.enabled || !c?.active || c.verified_at !== null || c.probe_offers >= MAX_OFFERS) return null;
			if (!fences.owner || fences.connectionGeneration !== c.generation || c.owner !== fences.owner)
				throw new DeliveryFailure("Probe connection changed.", "owner_stale", "stop");
			if (c.probe && now - c.probe.at < REOFFER_MS) return null;
			const offer: Offer = {
				offerId: randomBytes(ID_BYTES).toString("hex"),
				via: c.path,
				at: now,
				assignmentRevision: fences.assignmentRevision,
				endpointEpoch: fences.endpointEpoch,
				routeRevision: fences.routeRevision,
				owner: fences.owner,
				connectionGeneration: c.generation,
			};
			if (fences.bindingRevision !== undefined) offer.bindingRevision = fences.bindingRevision;
			tx.run(
				"UPDATE connection SET probe_offers=probe_offers+1,probe=? WHERE receiver_id=?",
				JSON.stringify(offer),
				id,
			);
			return {
				receiverId: id,
				offer,
				fences: { ...fences },
				previous: { probe: c.probe, probe_offers: c.probe_offers },
			};
		});
	}
	settleProbe(reservation: ProbeReservation, result: Settlement, deadline: number) {
		return this.database.transaction(deadline, (tx) => {
			const { receiverId, fences, offer, previous } = reservation;
			const current = queue.settlementCurrent(tx, receiverId, fences);
			if (!current) return false;
			const c = current.connection;
			// Acknowledgement can win the race with native settlement and is never undone.
			if (!c || c.verified_at !== null || c.probe?.offerId !== offer.offerId) return false;
			if (result.kind === "rejected") {
				tx.run(
					"UPDATE connection SET probe=?,probe_offers=? WHERE receiver_id=?",
					null,
					previous.probe_offers,
					receiverId,
				);
				return true;
			}
			const settled = { ...c.probe };
			if (result.kind === "uncertain") settled.uncertain = true;
			if (result.kind === "success" && result.turnId !== undefined) settled.turnId = result.turnId;
			tx.run("UPDATE connection SET probe=? WHERE receiver_id=?", JSON.stringify(settled), receiverId);
			return true;
		});
	}
	acquireEndpoint(
		id: string,
		revision: string,
		...request:
			| [role: Exclude<LockRole, "channel">, now: number, deadline: number]
			| [role: "channel", now: number, deadline: number, binding: BindingFences]
	) {
		const [role, now, deadline, binding] = request;
		return this.database.transaction(deadline, (tx) =>
			role === "channel"
				? this.acquireEndpointIn(tx, receiver(tx, id), revision, role, now, binding)
				: this.acquireEndpointIn(tx, receiver(tx, id), revision, role, now),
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
	acquireReply(selector: Selector, now: number, deadline: number, fences?: ActionFences) {
		return this.database.transaction(deadline, (tx) => {
			const { receiverId, batchId } = selector;
			const r = validateSelector(tx, selector);
			const captured = {
				assignmentRevision: r.assignment_revision,
				endpointEpoch: r.endpoint_epoch,
				routeRevision: r.route_revision,
				...fences,
			};
			if (fences) assertFences(tx, r.id, captured);
			const head = selectedHead(tx, selector);
			assertNoReply(tx, receiverId, { batchId });
			const start = processIdentity(process.pid);
			if (!start)
				throw new DeliveryFailure("Current process identity is unavailable.", "harness_pid_unavailable", "stop");
			const owner = randomBytes(ID_BYTES).toString("hex");
			tx.run("INSERT INTO reply_lock VALUES (?,?,?,?,?,?)", receiverId, batchId, owner, process.pid, start, now);
			return { owner, head, fences: captured };
		});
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
	validateSelector(selector: Selector, deadline: number, fences?: ActionFences) {
		return this.database.transaction(
			deadline,
			(tx) => {
				const r = validateSelector(tx, selector);
				const captured = {
					assignmentRevision: r.assignment_revision,
					endpointEpoch: r.endpoint_epoch,
					routeRevision: r.route_revision,
					...fences,
				};
				if (fences) assertFences(tx, r.id, captured);
				return { receiver: r, head: selectedHead(tx, selector), fences: captured };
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
			if (stop && failure.subsystem === "push") {
				tx.run("UPDATE receiver SET push_stopped_epoch=? WHERE id=?", r.endpoint_epoch, id);
				tx.run(
					"UPDATE connection SET active=0,verified_at=NULL,probe=NULL WHERE receiver_id=? AND generation=? AND owner=?",
					id,
					fences.connectionGeneration ?? null,
					fences.owner ?? null,
				);
			}
		});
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
			const id = selector.receiverId;
			const { receiver: r, lock } = assertFences(tx, id, fences);
			// Enabled receivers may still ingest this source.
			if (r.enabled)
				throw new DeliveryFailure("Disable the receiver before forgetting a source.", "receiver_enabled", "stop");

			// Destructive recovery belongs to the maintenance owner.
			if (lock?.role !== "maintenance")
				throw new DeliveryFailure("Source recovery requires the maintenance lock.", "receiver_locked", "stop");

			const saved = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", id, cursor.chatId);
			// A tail handshake cannot authorize replacing a changed checkpoint.
			if (
				!saved ||
				saved.generation !== cursor.generation ||
				saved.position !== cursor.position ||
				(replacement && replacement.chatId !== cursor.chatId)
			)
				throw new DeliveryFailure("Source changed during recovery.", "source_changed", "stop");

			// Offered references remain until explicit receipt or resolution.
			if (tx.get("SELECT 1 FROM inbox WHERE receiver_id=? AND chat_id=? AND phase='offered'", id, cursor.chatId))
				throw new DeliveryFailure("Source has an outstanding offer.", "receiver_batch_pending", "stop");
			assertNoReply(tx, id, { chatId: cursor.chatId });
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
			return { removedBatches: removed, orphaned };
		});
	}
	statusInputs(deadline: number, filter: { receiverId?: string; selectedContext?: string } = {}) {
		return this.database.transaction(
			deadline,
			(tx) =>
				tx
					.all<{ id: string }>(
						"SELECT id FROM receiver WHERE (? IS NULL OR id=?) AND (? IS NULL OR id=(SELECT receiver_id FROM assignment WHERE context_key=?)) ORDER BY created_at,id",
						filter.receiverId ?? null,
						filter.receiverId ?? null,
						filter.selectedContext ?? null,
						filter.selectedContext ?? null,
					)
					.map(({ id }) => {
						const r = receiver(tx, id);
						const lock = tx.get<EndpointLockRow>(
							"SELECT * FROM endpoint_lock WHERE endpoint_key=?",
							r.endpoint_key,
						);
						const depth =
							tx.get<{ n: number }>("SELECT count(*) AS n FROM inbox WHERE receiver_id=?", id)?.n ?? 0;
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
	private acquireEndpointIn(
		tx: JournalTransaction,
		r: ReceiverRow,
		revision: string,
		...request:
			| [role: Exclude<LockRole, "channel">, now: number]
			| [role: "channel", now: number, binding: BindingFences]
	) {
		const [role, now, binding] = request;
		const id = r.id;
		const a = assignment(tx, r.context_key);
		if (a?.state !== "active" || a.receiver_id !== id || a.revision !== revision)
			throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");
		// Channel ownership must capture a live binding before the lock becomes visible.
		if (role === "channel") {
			if (r.endpoint.harness !== "claude")
				throw new DeliveryFailure("Claude binding changed.", "binding_changed", "stop");
			assertBinding(tx, r, binding ?? {}, role);
		}

		const old = tx.get<EndpointLockRow>("SELECT * FROM endpoint_lock WHERE endpoint_key=?", r.endpoint_key);
		if (old && processOutcome(old.pid, old.process_start) !== "dead")
			throw new DeliveryFailure("Endpoint is locked.", "receiver_locked", "stop");
		const start = processIdentity(process.pid);
		if (!start)
			throw new DeliveryFailure("Current process identity is unavailable.", "harness_pid_unavailable", "stop");
		const owner = randomBytes(ID_BYTES).toString("hex");
		tx.run(
			"INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?) ON CONFLICT(endpoint_key) DO UPDATE SET receiver_id=excluded.receiver_id,role=excluded.role,owner=excluded.owner,pid=excluded.pid,process_start=excluded.process_start,acquired_at=excluded.acquired_at",
			r.endpoint_key,
			id,
			role,
			owner,
			process.pid,
			start,
			now,
		);
		return { owner, receiver: r, assignment: a };
	}
}
