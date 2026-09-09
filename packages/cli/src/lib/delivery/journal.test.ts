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
import type { Attempt, Failure } from "./types";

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
	const offer = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 20, deadline());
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
	const offer = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 500, deadline());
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
	const next = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 2000, deadline());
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
		},
		10000,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.ack(selector(r, offer.batchId), 10001, deadline());
	expect(j.receipts(r.id, deadline())).toHaveLength(RECEIPT_HISTORY);
	expect(j.ack(selector(r, offer.batchId), 10002, deadline()).advanced).toBe(false);
});

test("acquireWorker captures the selected revision atomically and ownerState rejects every stale fence", () => {
	const f = fixture();
	const r = selected(f.journal);
	const lock = f.journal.acquireWorker(r.id, Date.now(), deadline());
	expect(lock.assignment.revision).toBe(r.assignment_revision);
	const captured = { ...fences(r), owner: lock.owner };
	expect(f.journal.ownerState(r.id, captured, deadline()).lock?.owner).toBe(lock.owner);
	for (const stale of [
		{ owner: "other" },
		{ assignmentRevision: "other" },
		{ endpointEpoch: r.endpoint_epoch + 1 },
		{ routeRevision: r.route_revision + 1 },
	])
		expect(() => f.journal.ownerState(r.id, { ...captured, ...stale }, deadline())).toThrow();
	expect(() => f.journal.acquireWorker(r.id, Date.now(), deadline())).toThrow(
		expect.objectContaining({ code: "receiver_locked" }),
	);
});

test("SessionStart restarts stopped push through an epoch change without writing the connection row", () => {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	const connection = f.journal.connect(r.id, a, "codex", Date.now(), deadline());
	f.raw.query("UPDATE receiver SET push_unsupported=1 WHERE id=?").run(r.id);
	f.journal.failure(
		r.id,
		a,
		{
			code: "codex_push_unsupported",
			message: "Unsupported",
			subsystem: "push",
			endpointEpoch: r.endpoint_epoch,
			at: Date.now(),
		},
		true,
		deadline(),
	);
	f.journal.restartPush(r.id, a, deadline());
	expect(f.journal.receiver(r.id, deadline())).toMatchObject({
		endpoint_epoch: r.endpoint_epoch + 1,
		push_unsupported: 0,
		failure: null,
	});
	expect(f.journal.connection(r.id, deadline())).toEqual(connection);
	expect(() => f.journal.restartPush(r.id, a, deadline())).toThrow(expect.objectContaining({ code: "owner_stale" }));
});

test("SessionStart does not clear receipt_overdue or another subsystem's failure", () => {
	for (const [code, subsystem] of [
		["receipt_overdue", "push"],
		["source_missing", "ingest"],
	] as const) {
		const f = fixture();
		const r = selected(f.journal);
		const a = attempt(f.journal, r);
		f.journal.failure(
			r.id,
			a,
			{ code, subsystem, message: "Keep", endpointEpoch: r.endpoint_epoch, at: Date.now() },
			false,
			deadline(),
		);
		const before = f.journal.receiver(r.id, deadline());
		f.journal.restartPush(r.id, a, deadline());
		expect(f.journal.receiver(r.id, deadline())).toEqual({ ...before, endpoint_epoch: before.endpoint_epoch + 1 });
	}
});

test("receipt_overdue survives unrelated failure writes until ack or resolve", () => {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	f.journal.failure(
		r.id,
		a,
		{ code: "receipt_overdue", message: "Overdue", subsystem: "push", endpointEpoch: r.endpoint_epoch, at: 1 },
		false,
		deadline(),
	);
	f.journal.failure(
		r.id,
		a,
		{ code: "source_missing", message: "Missing", subsystem: "ingest", endpointEpoch: r.endpoint_epoch, at: 2 },
		true,
		deadline(),
	);
	expect(f.journal.receiver(r.id, deadline())).toMatchObject({
		enabled: 0,
		failure: { code: "receipt_overdue", at: 1 },
	});
});

test("unsupportedPush records capability and failure atomically under the captured owner", () => {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	expect(() => f.journal.unsupportedPush(r.id, { ...a, owner: "old" }, "Unsupported", 1, deadline())).toThrow();
	expect(f.journal.receiver(r.id, deadline())).toMatchObject({ push_unsupported: 0, failure: null });
	f.journal.unsupportedPush(r.id, a, "Unsupported", 1, deadline());
	expect(f.journal.receiver(r.id, deadline())).toMatchObject({
		push_unsupported: 1,
		failure: { code: "codex_push_unsupported", at: 1 },
	});
});

test("SessionStart renews an epoch after ingestion replaced and cleared the push diagnostic", () => {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	f.journal.failure(
		r.id,
		a,
		{ code: "codex_protocol_error", message: "Stopped", subsystem: "push", endpointEpoch: r.endpoint_epoch, at: 1 },
		true,
		deadline(),
	);
	f.journal.failure(
		r.id,
		a,
		{ code: "delivery_unavailable", message: "Retry", subsystem: "ingest", endpointEpoch: r.endpoint_epoch, at: 2 },
		false,
		deadline(),
	);
	f.journal.record(r.id, a, { type: "initialized" }, Date.now(), deadline());
	expect(f.journal.receiver(r.id, deadline()).failure).toBeNull();
	f.journal.restartPush(r.id, a, deadline());
	expect(f.journal.receiver(r.id, deadline()).endpoint_epoch).toBe(r.endpoint_epoch + 1);
});
test.each([
	"missing",
	"behind",
	"ahead",
	"generation",
] as const)("unowned ingestion rejects a %s transport cursor", (change) => {
	const { journal: j, raw } = fixture();
	const owner = selected(j);
	const r = selected(j, "codex:unowned");
	const a = attempt(j, r);
	baseline(j, r, a);
	if (change === "missing") raw.query("DELETE FROM transport_cursor WHERE receiver_id=?").run(r.id);
	if (change === "behind") raw.query("UPDATE transport_cursor SET position='0' WHERE receiver_id=?").run(r.id);
	if (change === "ahead") raw.query("UPDATE transport_cursor SET position='2' WHERE receiver_id=?").run(r.id);
	if (change === "generation")
		raw.query("UPDATE transport_cursor SET generation='changed',position='1' WHERE receiver_id=?").run(r.id);
	const before = j.checkpoints(r.id, deadline());
	expect(() => j.record(r.id, a, { type: "batch", batch: batch(1) }, 10, deadline())).toThrow(
		expect.objectContaining({ code: "stream_contract_violation" }),
	);
	expect(j.checkpoints(r.id, deadline())).toEqual(before);
	expect(j.inbox(r.id, deadline())).toEqual([]);
	expect(j.inbox(owner.id, deadline())).toEqual([]);
});

test("retained duplicate at the checkpoint advances through a full queue without allocating a sequence", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	for (let i = 0; i < QUEUE_LIMIT; i++) enqueue(j, r, a, i);
	raw.query("UPDATE source SET position='0' WHERE receiver_id=?").run(r.id);
	const next = j.receiver(r.id, deadline()).next_seq;
	j.record(r.id, a, { type: "batch", batch: batch() }, 500, deadline());
	expect(j.checkpoints(r.id, deadline()).checkpoints[0]?.position).toBe("1");
	expect(j.receiver(r.id, deadline()).next_seq).toBe(next);
	expect(j.inbox(r.id, deadline())).toHaveLength(QUEUE_LIMIT);
});

test("failed commit cannot leak newly staged source metadata", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	raw.exec("CREATE TABLE commit_failure(id TEXT REFERENCES receiver(id) DEFERRABLE INITIALLY DEFERRED)");
	raw.exec(
		"CREATE TRIGGER reject_scan AFTER UPDATE OF scan_at ON receiver BEGIN INSERT INTO commit_failure VALUES ('missing'); END",
	);
	const staged = a.staged;
	expect(() =>
		j.record(r.id, a, { type: "source", source: { chatId, generation, position: "0" } }, 10, deadline()),
	).toThrow(expect.objectContaining({ code: "journal_unavailable" }));
	expect(a.staged).toBe(staged);
	expect(a.staged.size).toBe(0);
	expect(j.receiver(r.id, deadline()).scan_at).toBeNull();
});

test("ingestion and adapter progress clear their failures within the successful transaction", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const failure: Failure = {
		code: "delivery_unavailable",
		message: "Unavailable",
		at: 1,
		subsystem: "ingest",
		endpointEpoch: r.endpoint_epoch,
	};
	j.failure(r.id, a, failure, false, deadline());
	j.record(r.id, a, { type: "source", source: { chatId, generation, position: "0" } }, 2, deadline());
	expect(j.receiver(r.id, deadline()).failure).toEqual(failure);
	j.record(r.id, a, { type: "initialized" }, 3, deadline());
	expect(j.receiver(r.id, deadline()).failure).toBeNull();
	const push = { ...failure, subsystem: "push" as const };
	j.failure(r.id, a, push, false, deadline());
	j.record(r.id, a, { type: "batch", batch: batch() }, 4, deadline());
	expect(j.receiver(r.id, deadline()).failure).toEqual(push);
	j.connect(r.id, a, "codex", 5, deadline());
	expect(j.receiver(r.id, deadline()).failure).toBeNull();
	j.failure(r.id, a, { ...push, code: "receipt_overdue" }, false, deadline());
	j.connect(r.id, a, "codex", 6, deadline());
	expect(j.receiver(r.id, deadline()).failure?.code).toBe("receipt_overdue");
});
