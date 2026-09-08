import { DeliverySource } from "@yellobook/server/delivery-protocol";
import type { JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import { pruneReceipts } from "./journal-queue";
import { assignment, owner, receiver, type StoredInbox } from "./journal-state";
import type { ReceiptRow, ReceiverRow, SourceRow } from "./types";

type Transfer = {
	chatId: string;
	from: ReceiverRow;
	to: ReceiverRow;
	source: SourceRow | null;
	rows: StoredInbox[];
	receipts: ReceiptRow[];
	suppress: string[];
};
function destination(tx: JournalTransaction, caller: ReceiverRow, id: string, release: boolean) {
	const to = receiver(tx, id);
	if (to.server_url !== caller.server_url || to.identity_id !== caller.identity_id)
		throw new DeliveryFailure(
			"Route destination belongs to another identity or server.",
			"identity_mismatch",
			"stop",
		);
	const a = assignment(tx, to.context_key);
	if (a?.state !== "active" || a.receiver_id !== id)
		throw new DeliveryFailure("Route destination is not actively assigned.", "assignment_transitioning", "stop");
	if (!release && !to.enabled)
		throw new DeliveryFailure("Route destination is disabled.", "receiver_disabled", "stop");
	return to;
}
function callerReceiver(tx: JournalTransaction, context: string, revision: string) {
	const a = assignment(tx, context);
	if (!a?.receiver_id)
		throw new DeliveryFailure("Routing requires an assigned native receiver.", "route_target_missing", "stop");
	if (a.state !== "active")
		throw new DeliveryFailure("Assignment is transitioning.", "assignment_transitioning", "stop");
	if (a.revision !== revision) throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");
	return receiver(tx, a.receiver_id);
}
export function route(
	tx: JournalTransaction,
	input: { contextKey: string; revision: string; chatId: string; to: string | null },
) {
	const { contextKey, revision, chatId, to } = input;
	if (!DeliverySource.shape.chatId.safeParse(chatId).success)
		throw new DeliveryFailure("Chat must be a UUID.", "route_target_missing", "stop");
	const caller = callerReceiver(tx, contextKey, revision);
	const defaultId = tx.get<{ receiver_id: string }>(
		"SELECT receiver_id FROM identity_default WHERE server_url=? AND identity_id=?",
		caller.server_url,
		caller.identity_id,
	)?.receiver_id;
	const targetId = to ?? defaultId;
	if (!targetId) throw new DeliveryFailure("Identity has no default receiver.", "route_target_missing", "stop");
	const target = destination(tx, caller, targetId, to === null);
	const from = owner(tx, caller, chatId);
	const explicit = tx.get<{ receiver_id: string }>(
		"SELECT receiver_id FROM chat_route WHERE server_url=? AND identity_id=? AND chat_id=?",
		caller.server_url,
		caller.identity_id,
		chatId,
	);
	const changed = to === null ? Boolean(explicit) : explicit?.receiver_id !== targetId;
	if (!changed) return { chatId, from, to: targetId, movedBatches: 0, changed: false };
	const transfer = from && from !== targetId ? validateTransfer(tx, chatId, receiver(tx, from), target) : null;
	const movedBatches = transfer ? applyTransfer(tx, transfer) : 0;
	if (to === null)
		tx.run(
			"DELETE FROM chat_route WHERE server_url=? AND identity_id=? AND chat_id=?",
			caller.server_url,
			caller.identity_id,
			chatId,
		);
	else
		tx.run(
			"INSERT INTO chat_route VALUES (?,?,?,?) ON CONFLICT(server_url,identity_id,chat_id) DO UPDATE SET receiver_id=excluded.receiver_id",
			caller.server_url,
			caller.identity_id,
			chatId,
			targetId,
		);
	// A default-owned claim creates a pin, even when it moves no batches.
	for (const id of new Set([from, targetId]))
		if (id) tx.run("UPDATE receiver SET route_revision=route_revision+1 WHERE id=?", id);
	return { chatId, from, to: targetId, movedBatches, changed: true };
}
export function setDefault(tx: JournalTransaction, context: string, revision: string) {
	const caller = callerReceiver(tx, context, revision);
	const to = destination(tx, caller, caller.id, false);
	const previous =
		tx.get<{ receiver_id: string }>(
			"SELECT receiver_id FROM identity_default WHERE server_url=? AND identity_id=?",
			to.server_url,
			to.identity_id,
		)?.receiver_id ?? null;
	if (previous === to.id) return { receiverId: to.id, previous, movedChats: 0, movedBatches: 0, changed: false };
	const plans: Transfer[] = [];
	if (previous) {
		const from = receiver(tx, previous);
		const chats = tx.all<{ chat_id: string }>(
			`SELECT chat_id FROM (SELECT chat_id FROM source WHERE receiver_id=? UNION SELECT chat_id FROM inbox WHERE receiver_id=? UNION SELECT chat_id FROM receipt WHERE receiver_id=?) WHERE chat_id NOT IN (SELECT chat_id FROM chat_route WHERE server_url=? AND identity_id=?) ORDER BY chat_id`,
			previous,
			previous,
			previous,
			to.server_url,
			to.identity_id,
		);
		for (const { chat_id } of chats) plans.push(validateTransfer(tx, chat_id, from, to));
	}
	// Validate every chat before applying any transfer, including checkpoint and digest collisions.
	let movedBatches = 0;
	for (const plan of plans) movedBatches += applyTransfer(tx, plan);
	tx.run(
		"INSERT INTO identity_default VALUES (?,?,?) ON CONFLICT(server_url,identity_id) DO UPDATE SET receiver_id=excluded.receiver_id",
		to.server_url,
		to.identity_id,
		to.id,
	);
	for (const id of [previous, to.id])
		if (id) tx.run("UPDATE receiver SET route_revision=route_revision+1 WHERE id=?", id);
	return { receiverId: to.id, previous, movedChats: plans.length, movedBatches, changed: true };
}

function validateTransfer(tx: JournalTransaction, chatId: string, from: ReceiverRow, to: ReceiverRow): Transfer {
	const fromRows = tx.all<StoredInbox>(
		"SELECT * FROM inbox WHERE receiver_id=? AND chat_id=? ORDER BY seq",
		from.id,
		chatId,
	);
	const toRows = tx.all<StoredInbox>(
		"SELECT * FROM inbox WHERE receiver_id=? AND chat_id=? ORDER BY seq",
		to.id,
		chatId,
	);
	if (fromRows.some((row) => row.phase === "offered"))
		throw new DeliveryFailure("Source has an outstanding batch.", "receiver_batch_pending", "stop");
	if (
		tx.get(
			"SELECT 1 FROM reply_lock l JOIN inbox i ON i.receiver_id=l.receiver_id AND i.id=l.batch_id WHERE i.chat_id=? AND i.receiver_id IN (?,?)",
			chatId,
			from.id,
			to.id,
		)
	)
		throw new DeliveryFailure("A reply is in progress for this chat.", "reply_in_progress", "stop");
	const receipts = tx.all<ReceiptRow>(
		"SELECT * FROM receipt WHERE chat_id=? AND receiver_id IN (?,?)",
		chatId,
		from.id,
		to.id,
	);
	const copies = new Map<
		string,
		{ chat_id: string; generation: string; start: string; end: string; digest: string }
	>();
	const retained = tx.all<{
		id: string;
		chat_id: string;
		generation: string;
		start: string;
		end: string;
		digest: string;
	}>(
		`
 WITH batches AS (
  SELECT id FROM inbox WHERE chat_id=? AND receiver_id IN (?,?)
  UNION SELECT batch_id FROM receipt WHERE chat_id=? AND receiver_id IN (?,?)
 ), copies AS (
  SELECT receiver_id,id,chat_id,generation,start,end,digest FROM inbox
  UNION ALL SELECT receiver_id,batch_id,chat_id,generation,start,end,digest FROM receipt
 ) SELECT c.* FROM copies c JOIN batches b ON b.id=c.id WHERE c.receiver_id IN (?,?)`,
		chatId,
		from.id,
		to.id,
		chatId,
		from.id,
		to.id,
		from.id,
		to.id,
	);
	for (const row of retained) {
		const previous = copies.get(row.id);
		if (
			previous &&
			(previous.chat_id !== row.chat_id ||
				previous.generation !== row.generation ||
				previous.start !== row.start ||
				previous.end !== row.end ||
				previous.digest !== row.digest)
		)
			throw new DeliveryFailure("Route batch content conflicts.", "route_conflict", "stop");
		copies.set(row.id, row);
	}

	const suppress = [...new Set(receipts.map((row) => row.batch_id))];
	if (toRows.some((row) => row.phase === "offered" && suppress.includes(row.id)))
		throw new DeliveryFailure("Transfer would suppress an offered batch.", "receiver_batch_pending", "stop");
	const source = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", from.id, chatId);
	const target = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", to.id, chatId);
	if (source && target && (source.generation !== target.generation || source.position !== target.position))
		throw new DeliveryFailure(
			`Route checkpoints conflict: ${source.position} and ${target.position}.`,
			"route_conflict",
			"stop",
		);
	return {
		chatId,
		from,
		to,
		source,
		rows: fromRows.filter((row) => !suppress.includes(row.id) && !toRows.some((other) => other.id === row.id)),
		receipts,
		suppress,
	};
}
function applyTransfer(tx: JournalTransaction, plan: Transfer) {
	const { chatId, from, to, source, rows, receipts, suppress } = plan;
	for (const id of suppress) tx.run("DELETE FROM inbox WHERE receiver_id IN (?,?) AND id=?", from.id, to.id, id);
	tx.run("DELETE FROM inbox WHERE receiver_id=? AND chat_id=?", from.id, chatId);
	// Reload next_seq because an earlier chat in this same default change may have allocated rows.
	const next = tx.get<{ next_seq: number }>("SELECT next_seq FROM receiver WHERE id=?", to.id)?.next_seq;
	if (next === undefined) throw new DeliveryFailure("Route destination disappeared.", "receiver_not_found", "stop");
	for (const [offset, row] of rows.entries())
		tx.run(
			"INSERT INTO inbox VALUES (?,?,?,?,?,?,?,?,?,'queued',?,NULL,?)",
			to.id,
			row.id,
			next + offset,
			row.chat_id,
			row.generation,
			row.start,
			row.end,
			row.digest,
			row.batch,
			row.offers,
			row.created_at,
		);
	tx.run("UPDATE receiver SET next_seq=next_seq+? WHERE id=?", rows.length, to.id);
	if (source)
		tx.run("INSERT OR IGNORE INTO source VALUES (?,?,?,?)", to.id, chatId, source.generation, source.position);
	tx.run("DELETE FROM source WHERE receiver_id=? AND chat_id=?", from.id, chatId);
	tx.run("DELETE FROM transport_cursor WHERE receiver_id=? AND chat_id=?", to.id, chatId);
	for (const row of receipts.filter((row) => row.receiver_id === from.id))
		tx.run(
			"INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(receiver_id,batch_id) DO UPDATE SET at=max(receipt.at,excluded.at),via=CASE WHEN receipt.via='ack' OR excluded.via='ack' THEN 'ack' ELSE 'resolve' END",
			to.id,
			row.batch_id,
			row.chat_id,
			row.generation,
			row.start,
			row.end,
			row.digest,
			row.at,
			row.via,
		);
	pruneReceipts(tx, from.id);
	pruneReceipts(tx, to.id);
	return rows.length;
}
