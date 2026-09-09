import { createHash } from "node:crypto";
import { DeliveryBatch, type DeliveryCursor, type DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { BATCH_ID_HEX_LENGTH, QUEUE_LIMIT } from "./constants";
import type { JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import { assertFences, owner } from "./journal-state";
import type { Attempt, Fences, ReceiptRow, ReceiverRow, SourceRow } from "./types";

export function batchIdentity(batch: DeliveryBatch) {
	const {
		source: { chatId, generation },
		start,
		end,
		messages,
	} = batch;
	const scalars = ["yello.batch.v3", chatId, generation, start, end];
	const ref = messages[0];
	// Tail is observation metadata. A later server tail cannot change batch identity or content.
	const content = ref ? [ref.position, ref.messageId, ref.fromAgentId, ref.toAgentId, ref.createdAt] : null;
	return {
		id: createHash("sha256").update(JSON.stringify(scalars)).digest("hex").slice(0, BATCH_ID_HEX_LENGTH),
		digest: createHash("sha256")
			.update(JSON.stringify([...scalars, content]))
			.digest("hex"),
	};
}
export function record(tx: JournalTransaction, id: string, attempt: Attempt, event: DeliveryStreamEvent, now: number) {
	const { receiver: r } = assertFences(tx, id, attempt);
	switch (event.type) {
		case "hello":
			if (event.identityId !== r.identity_id || event.runtimeId !== r.runtime_id)
				throw new DeliveryFailure(
					"Stream identity differs from the receiver.",
					"stream_contract_violation",
					"stop",
				);
			break;
		case "source":
			recordSource(tx, r, attempt, event.source);
			break;
		case "initialized":
			recordInitialized(tx, r, attempt, now);
			break;
		case "batch":
			// Discovery must commit before a batch can advance its checkpoint.
			if (r.baseline_at === null)
				throw new DeliveryFailure("Invalid batch or missing baseline.", "stream_contract_violation", "stop");
			recordBatch(tx, r, event.batch, now);
			break;
		case "heartbeat":
			break;
		case "error":
			return;
	}
	tx.run("UPDATE receiver SET scan_at=? WHERE id=?", now, id);
	// Staging discovery is not yet successful initialization. Progress cannot retire another subsystem's failure.
	if (event.type !== "hello" && (r.baseline_at !== null || event.type === "initialized"))
		tx.run(
			`UPDATE receiver SET failure=NULL WHERE id=?
			 AND json_extract(failure,'$.subsystem')='ingest'
			 AND json_extract(failure,'$.endpointEpoch')=?
			 AND json_extract(failure,'$.code')<>'receipt_overdue'`,
			id,
			r.endpoint_epoch,
		);
}
export function reconcile(
	tx: JournalTransaction,
	id: string,
	fences: Fences & { owner: string },
	cursors: DeliveryCursor[],
) {
	const { receiver: r } = assertFences(tx, id, fences);
	const present = new Set(cursors.map((c) => c.chatId));
	if (present.size !== cursors.length)
		throw new DeliveryFailure("Reconciliation returned duplicate chats.", "stream_contract_violation", "stop");
	for (const { chatId, generation, position } of cursors) {
		if (owner(tx, r, chatId) === r.id) continue;
		tx.run(
			"INSERT INTO transport_cursor VALUES (?,?,?,?) ON CONFLICT(receiver_id,chat_id) DO UPDATE SET generation=excluded.generation,position=excluded.position",
			id,
			chatId,
			generation,
			position,
		);
	}
	for (const cursor of tx.all<SourceRow>("SELECT * FROM transport_cursor WHERE receiver_id=?", id)) {
		if (!present.has(cursor.chat_id) || owner(tx, r, cursor.chat_id) === r.id)
			tx.run("DELETE FROM transport_cursor WHERE receiver_id=? AND chat_id=?", id, cursor.chat_id);
	}
}

function recordSource(tx: JournalTransaction, r: ReceiverRow, attempt: Attempt, source: DeliveryCursor) {
	const { chatId, generation, position } = source;
	// Partial discovery stays outside durable source rows until initialized.
	if (r.baseline_at === null) {
		const staged = attempt.staged.get(chatId);
		if (staged && (staged.generation !== generation || staged.position !== position))
			throw new DeliveryFailure("Conflicting staged source.", "stream_contract_violation", "stop");
		attempt.staged.set(chatId, source);
		return;
	}

	// Unowned discovery may refresh transport continuity but cannot alter owned checkpoints.
	if (owner(tx, r, chatId) !== r.id) {
		tx.run(
			"INSERT INTO transport_cursor VALUES (?,?,?,?) ON CONFLICT(receiver_id,chat_id) DO UPDATE SET generation=excluded.generation,position=excluded.position",
			r.id,
			chatId,
			generation,
			position,
		);
		return;
	}

	const previous = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", r.id, chatId);
	if (previous && (previous.generation !== generation || previous.position !== position))
		throw new DeliveryFailure("Conflicting owned source.", "stream_contract_violation", "stop");
	tx.run("INSERT OR IGNORE INTO source VALUES (?,?,?,?)", r.id, chatId, generation, position);
}

function recordInitialized(tx: JournalTransaction, r: ReceiverRow, attempt: Attempt, now: number) {
	const id = r.id;
	if (r.baseline_at !== null) return;
	for (const source of attempt.staged.values()) {
		const table = owner(tx, r, source.chatId) === r.id ? "source" : "transport_cursor";
		// Transfer can seed a source before this receiver commits its first complete discovery.
		if (
			tx.get(
				`SELECT 1 FROM ${table} WHERE receiver_id=? AND chat_id=? AND (generation<>? OR position<>?)`,
				id,
				source.chatId,
				source.generation,
				source.position,
			)
		)
			throw new DeliveryFailure(
				"Baseline conflicts with a transferred checkpoint.",
				"stream_contract_violation",
				"stop",
			);
		tx.run(`INSERT OR IGNORE INTO ${table} VALUES (?,?,?,?)`, id, source.chatId, source.generation, source.position);
	}
	tx.run("UPDATE receiver SET baseline_at=? WHERE id=?", now, id);
}

function recordBatch(tx: JournalTransaction, r: ReceiverRow, input: DeliveryBatch, now: number) {
	const parsed = DeliveryBatch.safeParse(input);
	if (!parsed.success)
		throw new DeliveryFailure("Invalid batch or missing baseline.", "stream_contract_violation", "stop");
	const batch = parsed.data;
	const {
		source: { chatId, generation },
		start,
		end,
		messages,
	} = batch;
	// Shape precedes ownership and duplicate lookup, including for retained batches.
	if (
		BigInt(end) !== BigInt(start) + 1n ||
		messages.length > 1 ||
		messages.some((ref) => ref.position !== start || ref.toAgentId !== r.identity_id)
	)
		throw new DeliveryFailure(
			"Expected one chat record and its incoming reference.",
			"stream_contract_violation",
			"stop",
		);
	if (owner(tx, r, chatId) !== r.id) {
		const cursor = tx.get<SourceRow>(
			"SELECT * FROM transport_cursor WHERE receiver_id=? AND chat_id=?",
			r.id,
			chatId,
		);
		if (!cursor || cursor.generation !== generation || cursor.position !== start)
			throw new DeliveryFailure(
				"Unowned batch does not continue its transport cursor.",
				"stream_contract_violation",
				"stop",
			);
		tx.run("UPDATE transport_cursor SET position=? WHERE receiver_id=? AND chat_id=?", end, r.id, chatId);
		return;
	}
	const source = tx.get<SourceRow>("SELECT * FROM source WHERE receiver_id=? AND chat_id=?", r.id, chatId);
	if (!source || source.generation !== generation)
		throw new DeliveryFailure("Batch source is missing or changed.", "stream_contract_violation", "stop");
	const { id, digest } = batchIdentity(batch);
	const copies = tx.all<{ chat_id: string; generation: string; start: string; end: string; digest: string }>(
		"SELECT chat_id,generation,start,end,digest FROM inbox WHERE receiver_id=? AND id=? UNION ALL SELECT chat_id,generation,start,end,digest FROM receipt WHERE receiver_id=? AND batch_id=?",
		r.id,
		id,
		r.id,
		id,
	);
	if (!batchContinues(batch, source, copies, digest)) return;

	const insert = messages.length > 0 && !copies.length;
	// A full queue cannot block a duplicate or an empty record from advancing the checkpoint.
	if (
		insert &&
		(tx.get<{ n: number }>("SELECT count(*) AS n FROM inbox WHERE receiver_id=?", r.id)?.n ?? 0) >= QUEUE_LIMIT
	)
		throw new DeliveryFailure("Receiver queue is full.", "receiver_queue_full", "retry");
	tx.run("UPDATE source SET position=? WHERE receiver_id=? AND chat_id=?", end, r.id, chatId);
	if (!insert) return;
	tx.run(
		"INSERT INTO inbox(receiver_id,id,seq,chat_id,generation,start,end,digest,batch,phase,created_at) VALUES (?,?,?,?,?,?,?,?,?,'queued',?)",
		r.id,
		id,
		r.next_seq,
		chatId,
		generation,
		start,
		end,
		digest,
		JSON.stringify(batch),
		now,
	);
	tx.run("UPDATE receiver SET next_seq=next_seq+1 WHERE id=?", r.id);
}

function batchContinues(
	batch: DeliveryBatch,
	source: SourceRow,
	copies: Pick<ReceiptRow, "chat_id" | "generation" | "start" | "end" | "digest">[],
	digest: string,
) {
	const {
		source: { chatId, generation },
		start,
		end,
	} = batch;
	if (
		copies.some(
			(row) =>
				row.chat_id !== chatId ||
				row.generation !== generation ||
				row.start !== start ||
				row.end !== end ||
				row.digest !== digest,
		)
	)
		throw new DeliveryFailure("Retained batch content differs.", "stream_contract_violation", "stop");

	// Only retained exact duplicates can fall behind the committed cursor.
	if (BigInt(start) < BigInt(source.position) && copies.length) return false;

	// New positions must continue the committed checkpoint without a gap.
	if (start !== source.position)
		throw new DeliveryFailure("Batch does not continue its checkpoint.", "stream_contract_violation", "stop");

	return true;
}
