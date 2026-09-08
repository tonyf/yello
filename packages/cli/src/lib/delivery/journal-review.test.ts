import { expect, test } from "bun:test";
import { OUTPUT_RESERVE_MS, QUEUE_LIMIT, REOFFER_MS } from "./constants";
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
	transition,
} from "./fixtures/journal";
import { processIdentity } from "./process-identity";
import type { Failure } from "./types";

function channel() {
	const f = fixture();
	const j = f.journal;
	const r = selected(j, "claude:review", { endpoint: { harness: "claude", sessionId: "review" } });
	const processStart = processIdentity(process.pid);
	if (!processStart) throw new Error("Expected current process identity");
	const binding = { pid: process.pid, processStart };
	const row = j.registerBinding({ ...binding, contextKey: r.context_key, hookStart: "1" }, 1, deadline());
	if (!row) throw new Error("Expected binding");
	const captured = { ...fences(r), binding, bindingRevision: row.binding_revision };
	return { ...f, j, r, captured };
}

test.each([
	"revision",
	"tuple",
] as const)("paused channel actions reject stale binding %s without endpoint ownership", (field) => {
	const { j, r, captured } = channel();
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: captured, via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("Expected offer");
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const t = transition(j, r, "preference", { preference: "paused" });
	j.enter(r.context_key, t, deadline());
	j.finalize(r.context_key, t.id, t.sourceRevision, 11, deadline());
	const current = j.receiver(r.id, deadline());
	const valid = { ...captured, ...fences(current) };
	const invalid =
		field === "revision"
			? { ...valid, bindingRevision: valid.bindingRevision + 1 }
			: { ...valid, binding: { ...valid.binding, processStart: "wrong" } };
	const s = selector(current, offer.batchId);
	for (const action of [
		() => j.ack(s, 12, deadline(), invalid),
		() => j.acquireReply(s, 12, deadline(), invalid),
		() => j.validateSelector(s, deadline(), invalid),
	])
		expect(action).toThrow(expect.objectContaining({ code: "binding_changed" }));
	expect(j.validateSelector(s, deadline(), valid).fences).toEqual(valid);
	const reply = j.acquireReply(s, 12, deadline(), valid);
	expect(reply.fences).toEqual(valid);
	j.releaseReply(r.id, offer.batchId, reply.owner, deadline());
	expect(j.ack(s, 13, deadline(), valid).advanced).toBe(true);
});

test("channel acquisition requires a current binding before inserting its lock", () => {
	const { j, raw, r, captured } = channel();
	// Exercise the runtime guard for JavaScript callers that lack the required typed argument.
	expect(() => Reflect.apply(j.acquireEndpoint, j, [r.id, r.assignment_revision, "channel", 2, deadline()])).toThrow(
		expect.objectContaining({ code: "binding_changed" }),
	);
	expect(() =>
		j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), { ...captured, bindingRevision: 99 }),
	).toThrow(expect.objectContaining({ code: "binding_changed" }));
	expect(raw.query("SELECT * FROM endpoint_lock").all()).toEqual([]);
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), captured);
	expect(lock.receiver.id).toBe(r.id);
});

test("Claude shell probe ack needs generation and a reserved probe but no MCP binding tuple", () => {
	const { j, r, captured } = channel();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), captured);
	const f = { ...captured, owner: lock.owner };
	const c = j.connect(r.id, f, "claude", 3, deadline());
	if (!c) throw new Error("Expected connection");
	const s = { ...selector(r, `probe-${c.generation}`), connectionGeneration: c.generation };
	expect(() => j.ack(selector(r, s.batchId), 4, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	expect(() => j.ack(s, 4, deadline())).toThrow(expect.objectContaining({ code: "batch_not_offered" }));
	const probe = j.reserveProbe(r.id, { ...f, connectionGeneration: c.generation }, 5, deadline());
	if (!probe) throw new Error("Expected probe");
	expect(j.ack(s, 6, deadline()).advanced).toBe(true);
	expect(j.settleProbe(probe, { kind: "rejected" }, deadline())).toBe(false);
	expect(j.connection(r.id, deadline())).toMatchObject({ verified_at: 6, probe: null });
});

test("channel ack selector errors precede stale action fences during a transition", () => {
	const { j, r, captured } = channel();
	const t = transition(j, r, "preference", { preference: "paused" });
	j.enter(r.context_key, t, deadline());
	expect(() => j.ack(selector(r, "unknown"), 12, deadline(), captured)).toThrow(
		expect.objectContaining({ code: "assignment_transitioning" }),
	);
});

test.each([
	"assignment",
	"epoch",
	"route",
	"owner",
	"binding",
	"connection",
] as const)("message and probe settlement each reject stale %s while their reserved offers remain intact", (field) => {
	const { j, raw, r, captured } = channel();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), captured);
	const a = { ...captured, owner: lock.owner, attemptId: "attempt", requested: [], staged: new Map() };
	baseline(j, r, a);
	enqueue(j, r, a);
	const c = j.connect(r.id, a, "claude", 7, deadline());
	if (!c) throw new Error("Expected connection");
	const f = { ...a, connectionGeneration: c.generation };
	const message = j.reserve({ receiverId: r.id, fences: f, via: "claude", render: () => "content" }, 10, deadline());
	const probe = j.reserveProbe(r.id, f, 10, deadline());
	if (!message || !probe) throw new Error("Expected reservations");
	const oldHead = j.head(r.id, deadline());
	const oldProbe = j.connection(r.id, deadline())?.probe;
	if (field === "assignment")
		raw.query("UPDATE assignment SET revision='replacement' WHERE context_key=?").run(r.context_key);
	if (field === "epoch") raw.query("UPDATE receiver SET endpoint_epoch=endpoint_epoch+1 WHERE id=?").run(r.id);
	if (field === "route") raw.query("UPDATE receiver SET route_revision=route_revision+1 WHERE id=?").run(r.id);
	if (field === "owner") raw.query("UPDATE endpoint_lock SET owner='replacement' WHERE receiver_id=?").run(r.id);
	if (field === "binding") raw.query("UPDATE claude_binding SET binding_revision=binding_revision+1").run();
	if (field === "connection")
		raw.query("UPDATE connection SET generation='replacement' WHERE receiver_id=?").run(r.id);
	expect(j.settle(message, { kind: "success", turnId: "stale" }, deadline())).toBe(false);
	expect(j.settleProbe(probe, { kind: "rejected" }, deadline())).toBe(false);
	expect(j.head(r.id, deadline())).toEqual(oldHead);
	expect(j.connection(r.id, deadline())?.probe).toEqual(oldProbe);
});

test("an old native settlement cannot overwrite a newer offer of the same head", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const input = { receiverId: r.id, fences: fences(r), via: "hook" as const, render: () => "content" };
	const first = j.reserve(input, 10, deadline());
	const next = j.reserve(input, 10 + REOFFER_MS, deadline());
	if (!first || !next) throw new Error("Expected reservations");
	expect(j.settle(first, { kind: "rejected" }, deadline())).toBe(false);
	expect(j.head(r.id, deadline())?.offer?.offerId).toBe(next.offer.offerId);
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

test("progress clears only the current subsystem and epoch and never receipt_overdue", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const f = fences(r);
	const push: Failure = {
		code: "push_failed",
		message: "Push failed",
		at: 1,
		subsystem: "push",
		endpointEpoch: r.endpoint_epoch,
	};
	j.failure(r.id, f, { ...push, subsystem: "ingest" }, false, deadline());
	j.failure(r.id, f, push, false, deadline());
	j.progress(r.id, f, "ingest", deadline());
	expect(j.receiver(r.id, deadline()).failure).toEqual(push);
	j.progress(r.id, f, "push", deadline());
	expect(j.receiver(r.id, deadline()).failure).toBeNull();
	raw.query("UPDATE receiver SET failure=? WHERE id=?").run(
		JSON.stringify({ ...push, endpointEpoch: r.endpoint_epoch - 1 }),
		r.id,
	);
	j.progress(r.id, f, "push", deadline());
	expect(j.receiver(r.id, deadline()).failure?.endpointEpoch).toBe(r.endpoint_epoch - 1);
	j.failure(r.id, f, { ...push, code: "receipt_overdue" }, false, deadline());
	j.progress(r.id, f, "push", deadline());
	j.progress(r.id, f, "ingest", deadline());
	expect(j.receiver(r.id, deadline()).failure?.code).toBe("receipt_overdue");
	expect(() => j.progress(r.id, { ...f, endpointEpoch: f.endpointEpoch - 1 }, "push", deadline())).toThrow(
		expect.objectContaining({ code: "owner_stale" }),
	);
});

test("standalone continuation deletion rejects stale fences and retains its receipt pin", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO continuation VALUES (?, 'chain',1,?,'batch',1)").run(r.context_key, r.id);
	expect(() => j.clearContinuation(r.id, { ...fences(r), routeRevision: 99 }, deadline())).toThrow(
		expect.objectContaining({ code: "routes_changed" }),
	);
	expect(j.continuation(r.context_key, deadline())?.last_batch_id).toBe("batch");
	j.clearContinuation(r.id, fences(r), deadline());
	expect(j.continuation(r.context_key, deadline())).toBeNull();
});

test.each(["dead", "unknown"] as const)("reply recovery handles a %s process without trusting PID alone", (state) => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("Expected offer");
	raw.query("INSERT INTO reply_lock VALUES (?,?,?,?,?,1)").run(
		r.id,
		offer.batchId,
		"previous",
		state === "dead" ? process.pid : 0,
		"unverifiable",
	);
	const acquire = () => j.acquireReply(selector(r, offer.batchId), 11, deadline());
	if (state === "unknown") {
		expect(acquire).toThrow(expect.objectContaining({ code: "reply_in_progress" }));
		expect(() => j.ack(selector(r, offer.batchId), 12, deadline())).toThrow(
			expect.objectContaining({ code: "reply_in_progress" }),
		);
	} else expect(acquire().owner).not.toBe("previous");
});

test("unrelated route changes invalidate settlement without altering the offered head", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const to = selected(j, "codex:two");
	const a = attempt(j, r);
	baseline(j, r, a, [chatId, otherChat]);
	enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("Expected offer");
	const head = j.head(r.id, deadline());
	j.route({ contextKey: r.context_key, revision: r.assignment_revision, chatId: otherChat, to: to.id }, deadline());
	expect(j.head(r.id, deadline())).toEqual(head);
	expect(j.settle(offer, { kind: "success" }, deadline())).toBe(false);
});

test("deadline expiry after a write rolls back all transaction changes", () => {
	const { database, raw } = fixture();
	expect(() =>
		database.transaction(performance.now() + OUTPUT_RESERVE_MS + 50, (tx) => {
			tx.run("INSERT INTO continuation VALUES ('context','chain',1,'receiver','batch',1)");
			Bun.sleepSync(80);
		}),
	).toThrow(expect.objectContaining({ code: "journal_busy" }));
	expect(raw.query("SELECT * FROM continuation").all()).toEqual([]);
});

test("status observations on a long-lived writer do not contend with another SQLite writer or decode the queue tail", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	enqueue(j, r, a, 1);
	raw.query("UPDATE inbox SET batch='{}' WHERE receiver_id=? AND seq=2").run(r.id);
	raw.exec("BEGIN IMMEDIATE");
	try {
		const status = j.statusInputs(performance.now() + OUTPUT_RESERVE_MS + 100);
		expect(status[0]?.depth).toBe(2);
		expect(status[0]?.head?.seq).toBe(1);
	} finally {
		raw.exec("ROLLBACK");
	}
});

test("amended indexes support history, chat transfers and binding/continuation lookups", () => {
	const { raw } = fixture();
	const queries = [
		["inbox_chat", "SELECT * FROM inbox WHERE receiver_id='r' AND chat_id='chat' ORDER BY seq"],
		["receipt_history", "SELECT batch_id FROM receipt WHERE receiver_id='r' ORDER BY at DESC,batch_id DESC"],
		["receipt_chat", "SELECT * FROM receipt WHERE receiver_id='r' AND chat_id='chat'"],
		["binding_context", "SELECT * FROM claude_binding WHERE context_key='context'"],
		["continuation_receipt", "SELECT 1 FROM continuation WHERE last_receiver_id='r' AND last_batch_id='b'"],
	];
	for (const [index, query] of queries) {
		const plan = raw
			.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${query}`)
			.all()
			.map((row) => row.detail)
			.join(" ");
		expect(plan).toContain(index ?? "");
		expect(plan).not.toContain("TEMP B-TREE");
	}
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
