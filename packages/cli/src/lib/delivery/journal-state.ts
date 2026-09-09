import type { JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import { processOutcome } from "./process-identity";
import { Batch, Endpoint, Failure, Offer, Transition } from "./schemas";
import type {
	AssignmentRow,
	BindingRow,
	ConnectionRow,
	EndpointLockRow,
	Fences,
	InboxRow,
	LockRole,
	ReceiverRow,
	ReplyLockRow,
	Selector,
} from "./types";

export function assignment(tx: JournalTransaction, context: string): AssignmentRow | null {
	const row = tx.get<Omit<AssignmentRow, "transition"> & { transition: string | null }>(
		"SELECT * FROM assignment WHERE context_key=?",
		context,
	);
	if (!row) return null;

	// Transition payloads are durable CAS input, so decode them before returning an assignment.
	if (row.state === "transitioning")
		return { ...row, state: "transitioning", transition: Transition.parse(JSON.parse(row.transition ?? "null")) };

	// Active assignments must not retain a pending transition payload.
	if (row.transition !== null)
		throw new DeliveryFailure("Malformed assignment transition.", "journal_unavailable", "stop");
	return { ...row, state: "active", transition: null };
}
export function receiver(tx: JournalTransaction, id: string): ReceiverRow {
	const row = tx.get<Omit<ReceiverRow, "endpoint" | "failure"> & { endpoint: string; failure: string | null }>(
		"SELECT * FROM receiver WHERE id=?",
		id,
	);
	if (!row) throw new DeliveryFailure("Receiver was not found.", "receiver_not_found", "stop");
	return {
		...row,
		endpoint: Endpoint.parse(JSON.parse(row.endpoint)),
		failure: row.failure === null ? null : Failure.parse(JSON.parse(row.failure)),
	};
}
export type StoredInbox = Omit<InboxRow, "batch" | "offer"> & { batch: string; offer: string | null };
function decodeInbox(row: StoredInbox): InboxRow {
	const parsed = Batch.safeParse(JSON.parse(row.batch));
	if (!parsed.success) throw new DeliveryFailure("Malformed journal batch.", "journal_unavailable", "stop");
	const batch = parsed.data;
	if (row.phase === "offered")
		return { ...row, batch, phase: "offered", offer: Offer.parse(JSON.parse(row.offer ?? "null")) };
	if (row.offer !== null) throw new DeliveryFailure("Malformed queued offer.", "journal_unavailable", "stop");
	return { ...row, batch, phase: "queued", offer: null };
}
export function inbox(tx: JournalTransaction, id: string): InboxRow[] {
	return tx.all<StoredInbox>("SELECT * FROM inbox WHERE receiver_id=? ORDER BY seq", id).map(decodeInbox);
}
export function head(tx: JournalTransaction, id: string): InboxRow | null {
	const row = tx.get<StoredInbox>("SELECT * FROM inbox WHERE receiver_id=? ORDER BY seq LIMIT 1", id);
	return row ? decodeInbox(row) : null;
}
export function connection(tx: JournalTransaction, id: string): ConnectionRow | null {
	const row = tx.get<Omit<ConnectionRow, "probe"> & { probe: string | null }>(
		"SELECT * FROM connection WHERE receiver_id=?",
		id,
	);
	return row ? { ...row, probe: row.probe === null ? null : Offer.parse(JSON.parse(row.probe)) } : null;
}

/** Shared by ingestion, reservations, settlement and reconciliation inside their transaction. */
export function assertFences(tx: JournalTransaction, id: string, fences: Fences) {
	const { assignmentRevision, endpointEpoch, routeRevision, owner, binding, bindingRevision, connectionGeneration } =
		fences;
	const r = receiver(tx, id);
	const a = assignment(tx, r.context_key);
	// A captured owner can only act for the selected assignment and endpoint lifetime.
	if (
		a?.state !== "active" ||
		a.receiver_id !== id ||
		a.revision !== assignmentRevision ||
		r.assignment_revision !== assignmentRevision ||
		r.endpoint_epoch !== endpointEpoch
	)
		throw new DeliveryFailure("Assignment or endpoint changed.", "owner_stale", "stop");

	// Route changes invalidate transport continuity even when the head is unchanged.
	if (r.route_revision !== routeRevision)
		throw new DeliveryFailure("Chat routes changed.", "routes_changed", "retry", 0);

	const lock =
		owner === undefined
			? null
			: tx.get<EndpointLockRow>(
					"SELECT * FROM endpoint_lock WHERE endpoint_key=? AND receiver_id=? AND owner=?",
					r.endpoint_key,
					id,
					owner,
				);
	if (owner !== undefined && (!lock || processOutcome(lock.pid, lock.process_start) === "dead"))
		throw new DeliveryFailure("Endpoint owner changed.", "owner_stale", "stop");

	assertBinding(tx, r, { binding, bindingRevision }, lock?.role);

	const c = connectionGeneration === undefined ? null : connection(tx, id);
	// Native callbacks belong to one connection within the captured endpoint lifetime.
	if (
		connectionGeneration !== undefined &&
		(!c?.active ||
			c.generation !== connectionGeneration ||
			c.owner !== owner ||
			c.endpoint_epoch !== endpointEpoch ||
			c.assignment_revision !== assignmentRevision)
	)
		throw new DeliveryFailure("Push connection changed.", "owner_stale", "stop");

	return { receiver: r, assignment: a, lock, connection: c };
}
/** Acquisition and paused channel actions share the same registry authorization. */
export function assertBinding(
	tx: JournalTransaction,
	r: ReceiverRow,
	fences: Pick<Fences, "binding" | "bindingRevision">,
	role?: LockRole,
) {
	const { binding, bindingRevision } = fences;
	if (r.endpoint.harness !== "claude") return;

	// Unbound hook and shell operations do not inherit an MCP instance's authorization.
	if (role !== "channel" && binding === undefined && bindingRevision === undefined) return;

	const row = binding
		? tx.get<BindingRow>(
				"SELECT * FROM claude_binding WHERE pid=? AND process_start=?",
				binding.pid,
				binding.processStart,
			)
		: null;
	if (
		!row ||
		row.context_key !== r.context_key ||
		row.binding_revision !== bindingRevision ||
		processOutcome(row.pid, row.process_start) !== "alive"
	)
		throw new DeliveryFailure("Claude binding changed.", "binding_changed", "stop");
}

export function owner(tx: JournalTransaction, r: ReceiverRow, chatId: string): string | null {
	return (
		tx.get<{ receiver_id: string }>(
			"SELECT receiver_id FROM chat_route WHERE server_url=? AND identity_id=? AND chat_id=?",
			r.server_url,
			r.identity_id,
			chatId,
		)?.receiver_id ??
		tx.get<{ receiver_id: string }>(
			"SELECT receiver_id FROM identity_default WHERE server_url=? AND identity_id=?",
			r.server_url,
			r.identity_id,
		)?.receiver_id ??
		null
	);
}

/** Acknowledgement checks receipts after this selector fence, before looking at the current head. */
export function validateSelector(tx: JournalTransaction, selector: Selector) {
	const { receiverId, contextKey, revision } = selector;
	const r = receiver(tx, receiverId);
	// A selector cannot acknowledge another context's queue.
	if (r.context_key !== contextKey)
		throw new DeliveryFailure("Receiver belongs to another context.", "receiver_context_mismatch", "stop");

	const a = assignment(tx, contextKey);
	// Pending transitions take precedence over stale revision or action fences.
	if (a?.state === "transitioning")
		throw new DeliveryFailure("Assignment is transitioning.", "assignment_transitioning", "stop");

	// Receipts never authorize actions through a superseded assignment.
	if (!a || a.receiver_id !== receiverId || a.revision !== revision)
		throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");

	// Manual contexts have no native acknowledgement grammar.
	if (a.preference === "manual") throw new DeliveryFailure("Receiver is manual.", "receiver_manual", "stop");
	return r;
}
export function selectedHead(tx: JournalTransaction, selector: Selector): InboxRow {
	const { receiverId, batchId } = selector;
	const first = head(tx, receiverId);
	// Report an unknown id before checking whether another batch is the head.
	if (!tx.get("SELECT 1 FROM inbox WHERE receiver_id=? AND id=?", receiverId, batchId))
		throw new DeliveryFailure("Batch is unknown.", "batch_unknown", "stop");

	// Native acknowledgement cannot skip queued predecessors.
	if (first?.id !== batchId) throw new DeliveryFailure("Batch is not the head.", "batch_mismatch", "stop");

	// Only a reserved presentation can be acknowledged or replied to.
	if (first.phase !== "offered") throw new DeliveryFailure("Batch has not been offered.", "batch_not_offered", "stop");
	return first;
}

/** Dead reply owners can be reclaimed. Unknown process identity still protects an in-flight reply. */
export function assertNoReply(
	tx: JournalTransaction,
	id: string,
	scope: { batchId?: string; chatId?: string },
	code: "reply_in_progress" | "internal_error" = "reply_in_progress",
) {
	const { batchId, chatId } = scope;
	const rows =
		batchId !== undefined
			? tx.all<ReplyLockRow>("SELECT * FROM reply_lock WHERE receiver_id=? AND batch_id=?", id, batchId)
			: chatId !== undefined
				? tx.all<ReplyLockRow>(
						"SELECT l.* FROM reply_lock l JOIN inbox i ON i.receiver_id=l.receiver_id AND i.id=l.batch_id WHERE l.receiver_id=? AND i.chat_id=?",
						id,
						chatId,
					)
				: tx.all<ReplyLockRow>("SELECT * FROM reply_lock WHERE receiver_id=?", id);
	for (const row of rows) {
		if (processOutcome(row.pid, row.process_start) !== "dead")
			throw new DeliveryFailure("A reply is in progress.", code, "stop");
		tx.run("DELETE FROM reply_lock WHERE receiver_id=? AND batch_id=? AND owner=?", id, row.batch_id, row.owner);
	}
}

/** Operator recovery also permits a same-machine Claude context to recover an orphaned receiver. */
export function validateRecovery(tx: JournalTransaction, selector: Selector) {
	const { contextKey, receiverId, revision } = selector;
	const r = receiver(tx, receiverId);
	const a = assignment(tx, r.context_key);
	// Recovery cannot mutate a receiver while its assignment is in flight.
	if (a?.state === "transitioning")
		throw new DeliveryFailure("Assignment is transitioning.", "assignment_transitioning", "stop");

	// Operator recovery still names the selected receiver and current revision.
	if (!a || a.receiver_id !== receiverId || a.revision !== revision)
		throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");

	if (r.context_key === contextKey) return { receiver: r, orphaned: false };

	// Only orphaned Claude sessions allow recovery from another same-machine context.
	if (r.endpoint.harness !== "claude" || !contextKey.startsWith("claude:"))
		throw new DeliveryFailure("Receiver belongs to another context.", "receiver_context_mismatch", "stop");

	const bindings = tx.all<BindingRow>("SELECT * FROM claude_binding WHERE context_key=?", r.context_key);
	if (bindings.some((row) => processOutcome(row.pid, row.process_start) !== "dead"))
		throw new DeliveryFailure("Claude receiver still has a live binding.", "receiver_context_mismatch", "stop");
	return { receiver: r, orphaned: true };
}
