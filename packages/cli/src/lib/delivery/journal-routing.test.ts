import { expect, test } from "bun:test";
import { RECEIPT_HISTORY } from "./constants";
import {
	attempt,
	baseline,
	chatId,
	deadline,
	enqueue,
	fences,
	fixture,
	generation,
	otherChat,
	selected,
	selector,
} from "./fixtures/journal";

function routed() {
	const f = fixture();
	const a = selected(f.journal);
	const b = selected(f.journal, "codex:two");
	const owner = attempt(f.journal, a);
	baseline(f.journal, a, owner, [chatId, otherChat]);
	return { ...f, a, b, owner };
}

test("claim creates an explicit pin for default ownership, then self route is a no-op", () => {
	const { journal: j, a, b } = routed();
	const before = j.receiver(a.id, deadline()).route_revision;
	expect(j.claim(a.context_key, a.assignment_revision, chatId, deadline())).toMatchObject({
		changed: true,
		movedBatches: 0,
		from: a.id,
		to: a.id,
	});
	expect(j.receiver(a.id, deadline()).route_revision).toBe(before + 1);
	expect(j.routes(a.server_url, a.identity_id, deadline()).routes).toHaveLength(1);
	expect(
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: a.id }, deadline()),
	).toMatchObject({ changed: false, movedBatches: 0 });
	j.setDefault(b.context_key, b.assignment_revision, deadline());
	expect(j.routes(a.server_url, a.identity_id, deadline()).routes[0]?.receiver_id).toBe(a.id);
});

test("transfer allocates destination seq in source order, moves checkpoints, deletes transport cursor and fences both readers", () => {
	const { journal: j, a, b, owner } = routed();
	enqueue(j, a, owner, 0);
	enqueue(j, a, owner, 1);
	const bOwner = attempt(j, b);
	baseline(j, b, bOwner, [chatId]);
	expect(
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline()),
	).toMatchObject({ changed: true, movedBatches: 2 });
	expect(j.inbox(a.id, deadline())).toEqual([]);
	expect(j.inbox(b.id, deadline()).map((x) => x.seq)).toEqual([1, 2]);
	expect(j.receiver(b.id, deadline()).next_seq).toBe(3);
	const view = j.statusInputs(deadline()).find((x) => x.receiver.id === b.id);
	expect(view?.sources[0]?.position).toBe("2");
	expect(view?.transportCursors).toEqual([]);
	expect(() => j.record(a.id, owner, { type: "heartbeat" }, 30, deadline())).toThrow(
		expect.objectContaining({ code: "routes_changed" }),
	);
	expect(() => j.record(b.id, bOwner, { type: "heartbeat" }, 30, deadline())).toThrow(
		expect.objectContaining({ code: "routes_changed" }),
	);
});

test("route_conflict on checkpoint mismatch preserves both positions and routing", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	raw.query("INSERT INTO source VALUES (?,?,?,?)").run(b.id, chatId, generation, "99");
	const before = j.statusInputs(deadline());
	expect(() =>
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline()),
	).toThrow(expect.objectContaining({ code: "route_conflict" }));
	expect(j.statusInputs(deadline())).toEqual(before);
	expect(j.routes(a.server_url, a.identity_id, deadline()).routes).toEqual([]);
});

test("route_conflict on digest mismatch and exact queued duplicates allocate no seq", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	raw.query(
		"INSERT INTO inbox SELECT ?,id,seq,chat_id,generation,start,end,'different',batch,phase,offers,offer,created_at FROM inbox WHERE receiver_id=?",
	).run(b.id, a.id);
	raw.query("UPDATE receiver SET next_seq=2 WHERE id=?").run(b.id);
	const input = { contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id };
	expect(() => j.route(input, deadline())).toThrow(expect.objectContaining({ code: "route_conflict" }));
	const head = j.head(a.id, deadline());
	if (!head) throw new Error("head");
	raw.query("UPDATE inbox SET digest=? WHERE receiver_id=?").run(head.digest, b.id);
	expect(j.route(input, deadline()).movedBatches).toBe(0);
	expect(j.inbox(b.id, deadline())).toHaveLength(1);
	expect(j.receiver(b.id, deadline()).next_seq).toBe(2);
});

test("receipts copy by chat, suppress exact queued rows and preserve ack and latest timestamp", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner, 0);
	enqueue(j, a, owner, 0, otherChat);
	const offer = j.reserve({ receiverId: a.id, fences: fences(a), via: "hook" }, 20, deadline());
	if (!offer) throw new Error("offer");
	const first = j.head(a.id, deadline());
	if (!first) throw new Error("head");
	j.ack(selector(a, offer.batchId), 21, deadline());
	raw.query("INSERT INTO inbox VALUES (?,?,?,?,?,?,?,?,?,'queued',0,NULL,?)").run(
		b.id,
		first.id,
		1,
		first.chat_id,
		first.generation,
		first.start,
		first.end,
		first.digest,
		JSON.stringify(first.batch),
		1,
	);
	raw.query("INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)").run(
		b.id,
		first.id,
		chatId,
		generation,
		"0",
		"1",
		first.digest,
		99,
		"resolve",
	);
	expect(
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline())
			.movedBatches,
	).toBe(0);
	expect(j.inbox(b.id, deadline())).toEqual([]);
	expect(j.inbox(a.id, deadline())[0]?.chat_id).toBe(otherChat);
	expect(j.receipts(b.id, deadline())).toMatchObject([{ chat_id: chatId, via: "ack", at: 99 }]);
	expect(j.receipts(a.id, deadline())).toHaveLength(1);
});

test("offered source row and reply lock refuse transfer", () => {
	const { journal: j, a, b, owner } = routed();
	enqueue(j, a, owner);
	const offer = j.reserve({ receiverId: a.id, fences: fences(a), via: "hook" }, 20, deadline());
	if (!offer) throw new Error("offer");
	const input = { contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id };
	expect(() => j.route(input, deadline())).toThrow(expect.objectContaining({ code: "receiver_batch_pending" }));
	const lock = j.acquireReply(selector(a, offer.batchId), 21, deadline());
	j.settle(offer, { kind: "rejected" }, deadline());
	expect(() => j.route(input, deadline())).toThrow(expect.objectContaining({ code: "reply_in_progress" }));
	j.releaseReply(a.id, offer.batchId, lock.owner, deadline());
	expect(j.route(input, deadline()).movedBatches).toBe(1);
});

test("a dead reply owner's lock is reclaimed by transfer instead of blocking it", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	const offer = j.reserve({ receiverId: a.id, fences: fences(a), via: "hook" }, 20, deadline());
	if (!offer) throw new Error("offer");
	j.acquireReply(selector(a, offer.batchId), 21, deadline());
	j.settle(offer, { kind: "rejected" }, deadline());
	raw.query("UPDATE reply_lock SET pid=?, process_start=? WHERE receiver_id=?").run(2147483646, "dead:0", a.id);
	const input = { contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id };
	expect(j.route(input, deadline()).movedBatches).toBe(1);
	expect(raw.query("SELECT 1 FROM reply_lock WHERE receiver_id=?").all(a.id)).toEqual([]);
});

test("receipt suppression refuses an offered destination row", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	const offer = j.reserve({ receiverId: a.id, fences: fences(a), via: "hook" }, 20, deadline());
	if (!offer) throw new Error("offer");
	raw.query(
		"INSERT INTO inbox SELECT ?,id,seq,chat_id,generation,start,end,digest,batch,phase,offers,offer,created_at FROM inbox WHERE receiver_id=?",
	).run(b.id, a.id);
	j.ack(selector(a, offer.batchId), 21, deadline());
	expect(() =>
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline()),
	).toThrow(expect.objectContaining({ code: "receiver_batch_pending" }));
});

test("default change validates all chats before applying any transfer", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner, 0);
	enqueue(j, a, owner, 0, otherChat);
	raw.query("INSERT INTO source VALUES (?,?,?,?)").run(b.id, otherChat, generation, "99");
	const before = j.statusInputs(deadline());
	expect(() => j.setDefault(b.context_key, b.assignment_revision, deadline())).toThrow(
		expect.objectContaining({ code: "route_conflict" }),
	);
	expect(j.statusInputs(deadline())).toEqual(before);
	expect(j.routes(a.server_url, a.identity_id, deadline()).default).toBe(a.id);
	raw.query("DELETE FROM source WHERE receiver_id=?").run(b.id);
	expect(j.setDefault(b.context_key, b.assignment_revision, deadline())).toMatchObject({
		changed: true,
		movedChats: 2,
		movedBatches: 2,
	});
	expect(j.inbox(b.id, deadline()).map((x) => x.seq)).toEqual([1, 2]);
});

test("empty route/default changes bump both route revisions and release accepts disabled default", () => {
	const { journal: j, raw, a, b } = routed();
	const input = { contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id };
	j.route(input, deadline());
	expect(j.receiver(a.id, deadline()).route_revision).toBe(1);
	expect(j.receiver(b.id, deadline()).route_revision).toBe(1);
	raw.query("UPDATE receiver SET enabled=0 WHERE id=?").run(a.id);
	expect(j.release(b.context_key, b.assignment_revision, chatId, deadline())).toMatchObject({
		changed: true,
		to: a.id,
	});
});

test("same batch id with different chat metadata conflicts across all retained copies", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	raw.query(
		"INSERT INTO inbox SELECT ?,id,seq,?,generation,start,end,digest,batch,phase,offers,offer,created_at FROM inbox WHERE receiver_id=?",
	).run(b.id, otherChat, a.id);
	expect(() =>
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline()),
	).toThrow(expect.objectContaining({ code: "route_conflict" }));
});

test("transfer before initial baseline preserves its checkpoint in discovery and initializes idempotently", () => {
	const { journal: j, a, b, owner } = routed();
	enqueue(j, a, owner);
	j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline());
	expect(j.checkpoints(b.id, deadline())).toEqual({
		start: "tail",
		checkpoints: [{ chatId, generation, position: "1" }],
	});
	const current = j.receiver(b.id, deadline());
	const next = attempt(j, current);
	j.record(b.id, next, { type: "source", source: { chatId, generation, position: "1" } }, 30, deadline());
	j.record(b.id, next, { type: "initialized" }, 31, deadline());
	expect(j.checkpoints(b.id, deadline())).toEqual({
		start: "resume",
		checkpoints: [{ chatId, generation, position: "1" }],
	});
	expect(j.inbox(b.id, deadline())).toHaveLength(1);
});

test.each([
	["inbox", "inbox"],
	["inbox", "receipt"],
	["receipt", "inbox"],
	["receipt", "receipt"],
] as const)("collision across source %s and destination %s aborts the whole transfer", (sourceLocation, destinationLocation) => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	const head = j.head(a.id, deadline());
	if (!head) throw new Error("Expected head");
	if (sourceLocation === "receipt") {
		raw.query(
			"INSERT INTO receipt SELECT receiver_id,id,chat_id,generation,start,end,digest,1,'ack' FROM inbox WHERE receiver_id=?",
		).run(a.id);
		raw.query("DELETE FROM inbox WHERE receiver_id=?").run(a.id);
	}
	if (destinationLocation === "inbox")
		raw.query("INSERT INTO inbox VALUES (?,?,?,?,?,?,?,?,?,'queued',0,NULL,1)").run(
			b.id,
			head.id,
			1,
			otherChat,
			head.generation,
			head.start,
			head.end,
			head.digest,
			JSON.stringify(head.batch),
		);
	else
		raw.query("INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)").run(
			b.id,
			head.id,
			otherChat,
			head.generation,
			head.start,
			head.end,
			head.digest,
			1,
			"ack",
		);
	const before = j.statusInputs(deadline());
	const receipts = [j.receipts(a.id, deadline()), j.receipts(b.id, deadline())];
	expect(() =>
		j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline()),
	).toThrow(expect.objectContaining({ code: "route_conflict" }));
	expect(j.statusInputs(deadline())).toEqual(before);
	expect([j.receipts(a.id, deadline()), j.receipts(b.id, deadline())]).toEqual(receipts);
});

test("transfer preserves raw batch bytes and prunes copied receipts while keeping continuation pins", () => {
	const { journal: j, raw, a, b, owner } = routed();
	enqueue(j, a, owner);
	const row = j.head(a.id, deadline());
	if (!row) throw new Error("Expected head");
	const stored = JSON.stringify(row.batch, null, 2);
	raw.query("UPDATE inbox SET batch=? WHERE receiver_id=?").run(stored, a.id);
	for (const id of [a.id, b.id]) {
		for (let i = 0; i <= RECEIPT_HISTORY + 2; i++)
			raw.query("INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)").run(
				id,
				`receipt-${i}`,
				chatId,
				generation,
				`${i}`,
				`${i + 1}`,
				"digest",
				i,
				"ack",
			);
		raw.query("INSERT INTO continuation VALUES (?,?,1,?,?,1)").run(`pin-${id}`, "chain", id, "receipt-0");
	}
	j.route({ contextKey: a.context_key, revision: a.assignment_revision, chatId, to: b.id }, deadline());
	expect(raw.query<{ batch: string }, [string]>("SELECT batch FROM inbox WHERE receiver_id=?").get(b.id)?.batch).toBe(
		stored,
	);
	for (const id of [a.id, b.id]) {
		const receipts = j.receipts(id, deadline());
		expect(receipts).toHaveLength(RECEIPT_HISTORY + 1);
		expect(receipts.some((receipt) => receipt.batch_id === "receipt-0")).toBe(true);
		expect(receipts.some((receipt) => receipt.batch_id === "receipt-1")).toBe(false);
	}
});
