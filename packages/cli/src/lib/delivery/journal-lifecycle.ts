import { randomBytes } from "node:crypto";
import { ID_BYTES } from "./constants";
import type { JournalTransaction } from "./database";
import { endpointKey } from "./endpoint";
import { DeliveryFailure } from "./errors";
import { assertNoReply, assignment, receiver } from "./journal-state";
import { compareProcessStart, processOutcome } from "./process-identity";
import { Transition } from "./schemas";
import type { BindingRow, EndpointLockRow, ReceiverRow, Transition as TransitionType } from "./types";

export function enter(tx: JournalTransaction, contextKey: string, value: TransitionType) {
	const transition = Transition.parse(value);
	const { sourceRevision, sourceReceiverId, target, startedAt } = transition;
	const current = assignment(tx, contextKey);
	// The source read by the caller must still be selected at entry.
	if (current?.state === "transitioning")
		throw new DeliveryFailure("Identity switch is pending.", "identity_switch_pending", "stop");

	// Entry must use the source snapshot that the caller actually resolved.
	if ((current?.revision ?? null) !== sourceRevision || (current?.receiver_id ?? null) !== sourceReceiverId)
		throw new DeliveryFailure("Assignment changed before transition entry.", "assignment_changed", "stop");

	// Explicit contexts cannot acquire a native receiver.
	if (
		contextKey.startsWith("explicit:") !== (target.endpoint === null) ||
		(target.endpoint === null && target.preference !== "manual")
	)
		throw new DeliveryFailure(
			"Explicit contexts require manual delivery without an endpoint.",
			"receiver_manual",
			"stop",
		);
	const existing = target.endpoint
		? tx.get<{ id: string }>(
				"SELECT id FROM receiver WHERE server_url=? AND identity_id=? AND context_key=?",
				target.serverUrl,
				target.identityId,
				contextKey,
			)
		: null;
	// Replay must not reset a retained receiver's established checkpoints.
	if (target.replay && existing)
		throw new DeliveryFailure("Replay requires a new receiver.", "replay_requires_new_receiver", "stop");

	if (!current) {
		const revision = randomBytes(ID_BYTES).toString("hex");
		const id = target.endpoint ? createReceiver(tx, contextKey, target, revision, startedAt).id : null;
		tx.run(
			"INSERT INTO assignment VALUES (?,?,?,?,?,?,?,?,?,?,?)",
			contextKey,
			target.serverUrl,
			revision,
			target.identityId,
			target.runtimeId,
			target.handle,
			target.preference,
			id,
			"transitioning",
			JSON.stringify(transition),
			startedAt,
		);
		return assignment(tx, contextKey);
	}
	if (current.receiver_id) enterReceiver(tx, current.receiver_id, transition);
	tx.run(
		"UPDATE assignment SET state='transitioning',transition=?,updated_at=? WHERE context_key=?",
		JSON.stringify(transition),
		startedAt,
		contextKey,
	);
	return assignment(tx, contextKey);
}
function enterReceiver(tx: JournalTransaction, id: string, transition: TransitionType) {
	const { kind, target } = transition;
	if (kind !== "preference" || target.preference === "manual") {
		if (tx.get("SELECT 1 FROM inbox WHERE receiver_id=? AND phase='offered'", id))
			throw new DeliveryFailure("A batch is awaiting receipt.", "receiver_batch_pending", "stop");
		assertNoReply(tx, id, {});
	}
	tx.run(
		"UPDATE receiver SET endpoint_epoch=endpoint_epoch+1,enabled=CASE WHEN ? THEN 0 ELSE enabled END WHERE id=?",
		Number(kind !== "preference" || target.preference !== "auto"),
		id,
	);
	tx.run("UPDATE connection SET active=0,verified_at=NULL,probe=NULL WHERE receiver_id=?", id);
}

export function pendingDisable(tx: JournalTransaction, contextKey: string, now: number) {
	const current = assignment(tx, contextKey);
	if (current?.state !== "transitioning")
		throw new DeliveryFailure("No pending transition.", "assignment_changed", "stop");
	current.transition.target.preference = "paused";
	tx.run(
		"UPDATE assignment SET transition=?,updated_at=? WHERE context_key=?",
		JSON.stringify(current.transition),
		now,
		contextKey,
	);
	if (current.receiver_id) tx.run("UPDATE receiver SET enabled=0 WHERE id=?", current.receiver_id);
	return current.transition;
}

export function finalize(
	tx: JournalTransaction,
	contextKey: string,
	transitionId: string,
	sourceRevision: string | null,
	now: number,
) {
	const current = assignment(tx, contextKey);
	// A stale caller has no authority to quiesce, restamp, or launch a target.
	if (
		current?.state !== "transitioning" ||
		current.transition.id !== transitionId ||
		current.transition.sourceRevision !== sourceRevision ||
		current.revision !== (sourceRevision ?? current.revision)
	)
		return null;
	const { target, kind, sourceReceiverId } = current.transition;
	const lock = tx.get<EndpointLockRow>(
		"SELECT l.* FROM endpoint_lock l JOIN receiver r ON r.endpoint_key=l.endpoint_key AND l.receiver_id=r.id WHERE r.id=?",
		sourceReceiverId,
	);
	if (lock && processOutcome(lock.pid, lock.process_start) !== "dead") return null;
	const revision = kind === "preference" ? current.revision : randomBytes(ID_BYTES).toString("hex");
	const targetRow = target.endpoint ? createReceiver(tx, contextKey, target, revision, now, sourceReceiverId) : null;
	const busy =
		target.endpoint &&
		targetRow &&
		tx.get(
			"SELECT 1 FROM receiver WHERE endpoint_key=? AND enabled=1 AND id<>?",
			endpointKey(target.endpoint),
			targetRow.id,
		);
	const preference = busy ? "paused" : target.preference;
	if (targetRow && target.endpoint) {
		tx.run(
			"UPDATE receiver SET assignment_revision=?,runtime_id=?,handle=?,endpoint=?,endpoint_key=?,endpoint_epoch=endpoint_epoch+1,enabled=?,failure=CASE WHEN ? THEN failure ELSE NULL END WHERE id=?",
			revision,
			target.runtimeId,
			target.handle,
			JSON.stringify(target.endpoint),
			endpointKey(target.endpoint),
			Number(preference === "auto"),
			Number(kind === "preference" && target.preference !== "auto"),
			targetRow.id,
		);
		tx.run("DELETE FROM connection WHERE receiver_id=?", targetRow.id);
	}
	tx.run(
		"UPDATE assignment SET server_url=?,revision=?,identity_id=?,runtime_id=?,handle=?,preference=?,receiver_id=?,state='active',transition=NULL,updated_at=? WHERE context_key=?",
		target.serverUrl,
		revision,
		target.identityId,
		target.runtimeId,
		target.handle,
		preference,
		targetRow?.id ?? null,
		now,
		contextKey,
	);
	return { assignment: assignment(tx, contextKey), endpointBusy: Boolean(busy) };
}

/** Receiver reuse preserves checkpoints, queue order, and receipts across identity round trips. */
function createReceiver(
	tx: JournalTransaction,
	contextKey: string,
	target: TransitionType["target"],
	revision: string,
	now: number,
	permittedExistingId: string | null = null,
): ReceiverRow {
	if (!target.endpoint) throw new DeliveryFailure("Native receiver requires an endpoint.", "receiver_manual", "stop");
	const existing = tx.get<{ id: string }>(
		"SELECT id FROM receiver WHERE server_url=? AND identity_id=? AND context_key=?",
		target.serverUrl,
		target.identityId,
		contextKey,
	);
	if (existing) {
		// A reselected historical receiver must not have in-flight work from its previous assignment.
		if (existing.id !== permittedExistingId) {
			if (tx.get("SELECT 1 FROM inbox WHERE receiver_id=? AND phase='offered'", existing.id))
				throw new DeliveryFailure("Target has an outstanding offer.", "internal_error", "stop");
			assertNoReply(tx, existing.id, {}, "internal_error");
		}
		return receiver(tx, existing.id);
	}
	const id = randomBytes(ID_BYTES).toString("hex");
	tx.run(
		"INSERT INTO receiver(id,server_url,identity_id,context_key,runtime_id,handle,assignment_revision,endpoint,endpoint_key,enabled,start_mode,created_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?)",
		id,
		target.serverUrl,
		target.identityId,
		contextKey,
		target.runtimeId,
		target.handle,
		revision,
		JSON.stringify(target.endpoint),
		endpointKey(target.endpoint),
		target.replay ? "replay" : "tail",
		now,
	);
	tx.run("INSERT OR IGNORE INTO identity_default VALUES (?,?,?)", target.serverUrl, target.identityId, id);
	return receiver(tx, id);
}

export function refreshHandle(
	tx: JournalTransaction,
	contextKey: string,
	revision: string,
	identityId: string,
	runtimeId: string,
	handle: string,
	now: number,
) {
	const a = assignment(tx, contextKey);
	if (a?.state !== "active" || a.revision !== revision || a.identity_id !== identityId || a.runtime_id !== runtimeId)
		throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");
	// Renames are metadata updates, so existing acknowledgement selectors remain valid.
	tx.run("UPDATE assignment SET handle=?,updated_at=? WHERE context_key=?", handle, now, contextKey);
	if (a.receiver_id) tx.run("UPDATE receiver SET handle=? WHERE id=?", handle, a.receiver_id);
	return assignment(tx, contextKey);
}

export function registerBinding(
	tx: JournalTransaction,
	input: { pid: number; processStart: string; contextKey: string; hookStart: string },
	now: number,
) {
	const { pid, processStart, contextKey, hookStart } = input;
	const old = tx.get<BindingRow>("SELECT * FROM claude_binding WHERE pid=? AND process_start=?", pid, processStart);
	const order = old ? compareProcessStart(hookStart, old.registered_by_start) : 1;
	if (order < 0 || (order === 0 && old?.context_key === contextKey)) return old;
	const ambiguous = order === 0;
	const revision = (old?.binding_revision ?? 0) + 1;
	tx.run(
		"INSERT INTO claude_binding VALUES (?,?,?,?,?,?) ON CONFLICT(pid,process_start) DO UPDATE SET context_key=excluded.context_key,binding_revision=excluded.binding_revision,registered_by_start=excluded.registered_by_start,registered_at=excluded.registered_at",
		pid,
		processStart,
		ambiguous ? "" : contextKey,
		revision,
		hookStart,
		now,
	);
	const invalidated = new Set(old ? [old.context_key] : []);
	if (ambiguous) invalidated.add(contextKey);
	for (const context of invalidated) invalidateBinding(tx, context, ambiguous || context !== contextKey, now);
	return tx.get<BindingRow>("SELECT * FROM claude_binding WHERE pid=? AND process_start=?", pid, processStart);
}
function invalidateBinding(tx: JournalTransaction, context: string, changed: boolean, now: number) {
	const a = assignment(tx, context);
	if (!a?.receiver_id) return;
	const r = receiver(tx, a.receiver_id);
	tx.run("UPDATE receiver SET endpoint_epoch=endpoint_epoch+1 WHERE id=?", r.id);
	tx.run("UPDATE connection SET active=0,probe=NULL,verified_at=NULL WHERE receiver_id=?", r.id);
	if (changed)
		tx.run(
			"UPDATE receiver SET enabled=0,failure=? WHERE id=?",
			JSON.stringify({
				code: "claude_session_changed",
				message: "Claude now serves another session.",
				at: now,
				subsystem: "lifecycle",
				endpointEpoch: r.endpoint_epoch + 1,
			}),
			r.id,
		);
}
