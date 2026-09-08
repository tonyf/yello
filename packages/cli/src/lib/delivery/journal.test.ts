import { expect, test } from "bun:test";
import { QUEUE_LIMIT, RECEIPT_HISTORY } from "./constants";
import {
	attempt,
	baseline,
	batch,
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
import { batchIdentity } from "./journal-ingest";
import type { Attempt } from "./types";

test("staging is discarded with a failed attempt and commits only at initialized", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	j.record(r.id, a, { type: "source", source: { chatId, generation, position: "12" } }, 1, deadline());
	expect(j.statusInputs(deadline())[0]?.sources).toEqual([]);
	const replacement: Attempt = { ...a, attemptId: "replacement", staged: new Map() };
	baseline(j, r, replacement);
	expect(j.checkpoints(r.id, deadline())).toEqual({
		start: "resume",
		checkpoints: [{ chatId, generation, position: "0" }],
	});
});

test("exact source duplicates are idempotent and conflicting staged or discovered sources are rejected", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const source = { chatId, generation, position: "0" };
	j.record(r.id, a, { type: "source", source }, 1, deadline());
	j.record(r.id, a, { type: "source", source }, 1, deadline());
	expect(() => j.record(r.id, a, { type: "source", source: { ...source, position: "1" } }, 1, deadline())).toThrow(
		expect.objectContaining({ code: "stream_contract_violation" }),
	);
	j.record(r.id, a, { type: "initialized" }, 2, deadline());
	expect(() =>
		j.record(
			r.id,
			a,
			{ type: "source", source: { ...source, generation: "2026-09-08T00:00:00.000Z" } },
			3,
			deadline(),
		),
	).toThrow(expect.objectContaining({ code: "stream_contract_violation" }));
	j.record(r.id, a, { type: "source", source: { ...source, chatId: otherChat } }, 4, deadline());
	expect(j.checkpoints(r.id, deadline()).checkpoints).toHaveLength(2);
});

test("batch identity uses fixed scalar order and excludes observation tail", () => {
	const b = batch();
	const renamed = {
		...b,
		tail: "900",
		messages: b.messages.map((m) => ({
			createdAt: m.createdAt,
			toAgentId: m.toAgentId,
			fromAgentId: m.fromAgentId,
			messageId: m.messageId,
			position: m.position,
		})),
	};
	expect(batchIdentity(b)).toEqual(batchIdentity(renamed));
	expect(batchIdentity(b).id).toMatch(/^[a-f0-9]{32}$/);
	expect(batchIdentity(b).digest).toHaveLength(64);
});

test("duplicate behind checkpoint is ignored by digest, conflicting digest and missing retained rows are rejected", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	const b = enqueue(j, r, a);
	j.record(r.id, a, { type: "batch", batch: { ...b, tail: "8" } }, 12, deadline());
	expect(j.inbox(r.id, deadline())).toHaveLength(1);
	expect(j.receiver(r.id, deadline()).next_seq).toBe(2);
	expect(() =>
		j.record(
			r.id,
			a,
			{ type: "batch", batch: { ...b, messages: b.messages.map((m) => ({ ...m, messageId: "conflict" })) } },
			13,
			deadline(),
		),
	).toThrow(expect.objectContaining({ code: "stream_contract_violation" }));
	const empty = batch(1);
	empty.messages = [];
	j.record(r.id, a, { type: "batch", batch: empty }, 14, deadline());
	expect(() => j.record(r.id, a, { type: "batch", batch: empty }, 15, deadline())).toThrow(
		expect.objectContaining({ code: "stream_contract_violation" }),
	);
});

test("duplicate receipt at checkpoint advances without allocating seq and validates metadata first", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	const b = enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		20,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.ack(selector(r, offer.batchId), 21, deadline());
	raw.query("UPDATE source SET position='0' WHERE receiver_id=?").run(r.id);
	j.record(r.id, a, { type: "batch", batch: b }, 22, deadline());
	expect(j.head(r.id, deadline())).toBeNull();
	expect(j.receiver(r.id, deadline()).next_seq).toBe(2);
	raw.query("UPDATE receipt SET digest='corrupt' WHERE receiver_id=?").run(r.id);
	expect(() => j.record(r.id, a, { type: "batch", batch: b }, 23, deadline())).toThrow(
		expect.objectContaining({ code: "stream_contract_violation" }),
	);
});

test("batch shape validation precedes duplicate and ownership checks", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	const b = enqueue(j, r, a);
	for (const invalid of [
		{ ...b, end: "2" },
		{ ...b, messages: [...b.messages, ...b.messages] },
		{ ...b, messages: b.messages.map((m) => ({ ...m, toAgentId: m.fromAgentId })) },
	])
		expect(() => j.record(r.id, a, { type: "batch", batch: invalid }, 13, deadline())).toThrow(
			expect.objectContaining({ code: "stream_contract_violation" }),
		);
});

test("queue-full retains checkpoint and event, next_seq remains monotonic after ack", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	for (let n = 0; n < QUEUE_LIMIT; n++) enqueue(j, r, a, n);
	expect(() => enqueue(j, r, a, QUEUE_LIMIT)).toThrow(expect.objectContaining({ code: "receiver_queue_full" }));
	expect(j.checkpoints(r.id, deadline()).checkpoints[0]?.position).toBe(String(QUEUE_LIMIT));
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		500,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.ack(selector(r, offer.batchId), 501, deadline());
	enqueue(j, r, a, QUEUE_LIMIT);
	expect(j.inbox(r.id, deadline()).at(-1)?.seq).toBe(QUEUE_LIMIT + 1);
});

test("receipt pruning skips continuation pins and prunes a released pin in the same transaction", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve(
		{
			receiverId: r.id,
			fences: fences(r),
			via: "hook",
			event: "Stop",
			continuation: { active: false, chainId: "chain" },
			render: () => "content",
		},
		20,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.ack(selector(r, offer.batchId), 21, deadline());
	const insert = raw.query("INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)");
	for (let n = 0; n < RECEIPT_HISTORY; n++)
		insert.run(r.id, `receipt-${String(n).padStart(4, "0")}`, chatId, generation, "0", "1", "digest", 30 + n, "ack");
	enqueue(j, r, a, 1);
	const next = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		2000,
		deadline(),
	);
	if (!next) throw new Error("offer");
	j.ack(selector(r, next.batchId), 2001, deadline());
	expect(j.receipts(r.id, deadline())).toHaveLength(RECEIPT_HISTORY + 1);
	expect(j.ack(selector(r, offer.batchId), 2002, deadline()).advanced).toBe(false);
	j.clearContinuation(r.id, fences(j.receiver(r.id, deadline())), deadline());
	expect(j.receipts(r.id, deadline())).toHaveLength(RECEIPT_HISTORY);
	expect(() => j.ack(selector(r, offer.batchId), 2003, deadline())).toThrow(
		expect.objectContaining({ code: "batch_unknown" }),
	);
});

test("unowned transport cursors are created, advanced and refreshed without changing owned data", () => {
	const { journal: j } = fixture();
	const first = selected(j);
	const r = selected(j, "codex:two");
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	expect(j.inbox(r.id, deadline())).toEqual([]);
	expect(j.checkpoints(r.id, deadline()).checkpoints[0]?.position).toBe("1");
	j.reconcile(
		r.id,
		a,
		[
			{ chatId, generation, position: "90" },
			{ chatId: otherChat, generation, position: "50" },
		],
		deadline(),
	);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toHaveLength(2);
	j.reconcile(r.id, a, [{ chatId: otherChat, generation, position: "51" }], deadline());
	expect(j.checkpoints(r.id, deadline()).checkpoints).toEqual([{ chatId: otherChat, generation, position: "51" }]);
	expect(j.statusInputs(deadline()).find((x) => x.receiver.id === first.id)?.sources).toEqual([]);
	expect(() => j.reconcile(r.id, { ...a, routeRevision: 10 }, [], deadline())).toThrow(
		expect.objectContaining({ code: "routes_changed" }),
	);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toHaveLength(1);
});

test("malformed stored JSON is journal_unavailable", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("UPDATE receiver SET failure=? WHERE id=?").run('{"code":3}', r.id);
	expect(() => j.receiver(r.id, deadline())).toThrow(expect.objectContaining({ code: "journal_unavailable" }));
});

test("a recent continuation pin stays inside the normal receipt history window", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const insert = raw.query("INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)");
	for (let n = 0; n < RECEIPT_HISTORY; n++)
		insert.run(r.id, `older-${n}`, chatId, generation, "0", "1", "digest", n, "ack");
	const offer = j.reserve(
		{
			receiverId: r.id,
			fences: fences(r),
			via: "hook",
			event: "Stop",
			continuation: { active: false, chainId: "chain" },
			render: () => "content",
		},
		10000,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.ack(selector(r, offer.batchId), 10001, deadline());
	expect(j.receipts(r.id, deadline())).toHaveLength(RECEIPT_HISTORY);
	expect(j.ack(selector(r, offer.batchId), 10002, deadline()).advanced).toBe(false);
});
