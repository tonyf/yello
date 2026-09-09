import { randomBytes } from "node:crypto";
import { ID_BYTES, MAX_CONTINUATIONS, MAX_OFFERS, RECEIPT_HISTORY, REOFFER_MS } from "./constants";
import type { JournalTransaction } from "./database";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import {
	assertFences,
	assertNoReply,
	connection,
	head as queueHead,
	selectedHead,
	validateRecovery,
} from "./journal-state";
import { processOutcome } from "./process-identity";
import type {
	ContinuationRow,
	EndpointLockRow,
	Fences,
	InboxRow,
	Offer,
	ReceiptRow,
	ReceiverRow,
	Reservation,
	Selector,
	Settlement,
} from "./types";

export type ReserveInput = {
	receiverId: string;
	fences: Fences;
	via: Offer["via"];
	event?: Offer["event"];
	continuation?: { active: boolean; chainId: string };
};
export function reserve(tx: JournalTransaction, input: ReserveInput, now: number) {
	const { receiverId, fences, via, continuation } = input;
	const { receiver: r, assignment: a } = assertFences(tx, receiverId, fences);
	// Paused or disabled receivers retain their queue without presenting it.
	if (a.preference !== "auto" || !r.enabled) return null;

	// Push reservations require both ownership and an active captured connection.
	if (via !== "hook" && (!fences.owner || !fences.connectionGeneration))
		throw new DeliveryFailure("Push reservation requires its connection and owner.", "owner_stale", "stop");
	if (continuation && !continuation.active) clearContinuation(tx, r.context_key);
	const previous = continuation
		? tx.get<ContinuationRow>("SELECT * FROM continuation WHERE context_key=?", r.context_key)
		: null;
	// A continuation can advance only after its previous block was acknowledged.
	if (
		previous &&
		(previous.blocks >= MAX_CONTINUATIONS ||
			!tx.get(
				"SELECT 1 FROM receipt WHERE receiver_id=? AND batch_id=? AND via='ack'",
				previous.last_receiver_id,
				previous.last_batch_id,
			))
	)
		return null;
	const head = queueHead(tx, receiverId);
	// Empty queues have no presentation to reserve.
	if (!head) return null;
	return reserveHead(tx, input, r, head, previous, now);
}

function reserveHead(
	tx: JournalTransaction,
	input: ReserveInput,
	r: ReceiverRow,
	head: InboxRow,
	previous: ContinuationRow | null,
	now: number,
) {
	const { receiverId, fences, via, event, continuation } = input;
	// An outstanding offer retains its cooldown even after a disconnect.
	if (head.phase === "offered" && now - head.offer.at < REOFFER_MS) return null;

	// Exhausted presentation budgets wait for explicit receipt or resolution.
	if (head.offers >= MAX_OFFERS) {
		tx.run(
			"UPDATE receiver SET failure=? WHERE id=?",
			JSON.stringify({
				code: "receipt_overdue",
				message: "Acknowledge or resolve the outstanding batch.",
				at: now,
				subsystem: via === "hook" ? "hook" : "push",
				endpointEpoch: r.endpoint_epoch,
			}),
			receiverId,
		);
		return null;
	}
	assertNoReply(tx, receiverId, { batchId: head.id });

	const content = deliveryContent(head, r, event ?? "native");
	const offer: Offer = {
		offerId: randomBytes(ID_BYTES).toString("hex"),
		via,
		at: now,
		assignmentRevision: fences.assignmentRevision,
		endpointEpoch: fences.endpointEpoch,
		routeRevision: fences.routeRevision,
		owner: fences.owner,
		bindingRevision: fences.bindingRevision,
		connectionGeneration: fences.connectionGeneration,
		event,
	};
	tx.run(
		"UPDATE inbox SET phase='offered',offers=offers+1,offer=? WHERE receiver_id=? AND id=?",
		JSON.stringify(offer),
		receiverId,
		head.id,
	);
	if (continuation) {
		tx.run(
			"INSERT INTO continuation VALUES (?,?,1,?,?,?) ON CONFLICT(context_key) DO UPDATE SET blocks=blocks+1,last_receiver_id=excluded.last_receiver_id,last_batch_id=excluded.last_batch_id,updated_at=excluded.updated_at",
			r.context_key,
			continuation.chainId,
			receiverId,
			head.id,
			now,
		);
		pruneReceipts(tx, previous?.last_receiver_id ?? receiverId);
	}
	return {
		receiverId,
		batchId: head.id,
		chat_id: head.chat_id,
		offer,
		fences: { ...fences },
		previous: { phase: head.phase, offers: head.offers, offer: head.offer },
		content,
	};
}

export function settle(tx: JournalTransaction, reservation: Reservation, result: Settlement) {
	const { receiverId, batchId, offer, fences, previous } = reservation;
	if (!settlementCurrent(tx, receiverId, fences)) return false;
	const head = queueHead(tx, receiverId);
	if (head?.id !== batchId || head.phase !== "offered" || head.offer.offerId !== offer.offerId) return false;
	if (result.kind === "rejected") {
		// A failed repeat restores the previous offer, including uncertainty and its original age.
		tx.run(
			"UPDATE inbox SET phase=?,offers=?,offer=? WHERE receiver_id=? AND id=?",
			previous.phase,
			previous.offers,
			previous.offer === null ? null : JSON.stringify(previous.offer),
			receiverId,
			batchId,
		);
		return true;
	}
	const settled = { ...head.offer };
	if (result.kind === "uncertain") settled.uncertain = true;
	if (result.kind === "success" && result.turnId !== undefined) settled.turnId = result.turnId;
	tx.run("UPDATE inbox SET offer=? WHERE receiver_id=? AND id=?", JSON.stringify(settled), receiverId, batchId);
	return true;
}
export function settlementCurrent(tx: JournalTransaction, id: string, fences: Fences) {
	try {
		const current = assertFences(tx, id, { ...fences, connectionGeneration: undefined });
		const c = fences.connectionGeneration === undefined ? null : connection(tx, id);
		// Settlement captures the generation, even when its transport has disconnected.
		if (
			fences.connectionGeneration !== undefined &&
			(!c ||
				c.generation !== fences.connectionGeneration ||
				c.owner !== fences.owner ||
				c.endpoint_epoch !== fences.endpointEpoch ||
				c.assignment_revision !== fences.assignmentRevision)
		)
			return null;
		return { ...current, connection: c };
	} catch (error) {
		if (
			error instanceof DeliveryFailure &&
			["owner_stale", "routes_changed", "binding_changed", "receiver_not_found"].includes(error.code)
		)
			return null;
		throw error;
	}
}

export function ack(tx: JournalTransaction, selector: Selector, now: number) {
	const { receiverId, batchId } = selector;
	// Retained receipts are authoritative even after the queue head advances or disappears.
	if (tx.get("SELECT 1 FROM receipt WHERE receiver_id=? AND batch_id=?", receiverId, batchId))
		return { batchId, advanced: false };
	const head = selectedHead(tx, selector);
	assertNoReply(tx, receiverId, { batchId });
	complete(tx, head, "ack", now);
	return { batchId, advanced: true };
}
export function resolve(
	tx: JournalTransaction,
	selector: Selector,
	owner: string,
	action: "received" | "retry",
	now: number,
) {
	const { receiverId, batchId } = selector;
	const { receiver: r, orphaned } = validateRecovery(tx, selector);
	if (r.enabled) throw new DeliveryFailure("Disable the receiver before resolving.", "receiver_enabled", "stop");
	const lock = tx.get<EndpointLockRow>(
		"SELECT * FROM endpoint_lock WHERE endpoint_key=? AND receiver_id=? AND owner=? AND role='maintenance'",
		r.endpoint_key,
		receiverId,
		owner,
	);
	if (!lock || processOutcome(lock.pid, lock.process_start) === "dead")
		throw new DeliveryFailure("Resolution requires the maintenance lock.", "receiver_locked", "stop");
	const head = queueHead(tx, receiverId);
	if (head?.id !== batchId) throw new DeliveryFailure("Resolve must name the head.", "batch_mismatch", "stop");
	assertNoReply(tx, receiverId, { batchId });
	if (action === "received") complete(tx, head, "resolve", now);
	else {
		tx.run("UPDATE inbox SET phase='queued',offers=0,offer=NULL WHERE receiver_id=? AND id=?", receiverId, batchId);
		tx.run(
			"UPDATE receiver SET failure=NULL WHERE id=? AND json_extract(failure,'$.code')='receipt_overdue'",
			receiverId,
		);
	}
	return { batchId, action, orphaned };
}
export function complete(tx: JournalTransaction, head: InboxRow, via: ReceiptRow["via"], now: number) {
	tx.run("DELETE FROM inbox WHERE receiver_id=? AND id=?", head.receiver_id, head.id);
	tx.run(
		"INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)",
		head.receiver_id,
		head.id,
		head.chat_id,
		head.generation,
		head.start,
		head.end,
		head.digest,
		now,
		via,
	);
	pruneReceipts(tx, head.receiver_id);
	tx.run(
		"UPDATE receiver SET failure=NULL WHERE id=? AND json_extract(failure,'$.code')='receipt_overdue'",
		head.receiver_id,
	);
}
export function pruneReceipts(tx: JournalTransaction, id: string) {
	// Retain the newest history window plus any older receipts still named by a continuation.
	tx.run(
		`DELETE FROM receipt WHERE receiver_id=? AND batch_id IN (
 SELECT batch_id FROM receipt WHERE receiver_id=? ORDER BY at DESC,batch_id DESC LIMIT -1 OFFSET ?)
 AND NOT EXISTS (SELECT 1 FROM continuation c WHERE c.last_receiver_id=receipt.receiver_id AND c.last_batch_id=receipt.batch_id)`,
		id,
		id,
		RECEIPT_HISTORY,
	);
}
export function clearContinuation(tx: JournalTransaction, contextKey: string) {
	const old = tx.get<ContinuationRow>("SELECT * FROM continuation WHERE context_key=?", contextKey);
	tx.run("DELETE FROM continuation WHERE context_key=?", contextKey);
	if (old) pruneReceipts(tx, old.last_receiver_id);
}
