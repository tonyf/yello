import { expect, test } from "bun:test";
import { MAX_CONTINUATIONS, MAX_OFFERS, REOFFER_MS } from "./constants";
import {
	attempt,
	baseline,
	channelFixture,
	chatId,
	deadline,
	enqueue,
	fences,
	fixture,
	selected,
	selector,
	transition,
} from "./fixtures/journal";

function queued() {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	return { ...f, r, a };
}

test("reserve refuses MAX_OFFERS, writes receipt_overdue, and ack clears the failure", () => {
	const { journal: j, r } = queued();
	for (let n = 0; n < MAX_OFFERS; n++)
		expect(
			j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, n * REOFFER_MS, deadline()),
		).not.toBeNull();
	expect(
		j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, MAX_OFFERS * REOFFER_MS, deadline()),
	).toBeNull();
	expect(j.receiver(r.id, deadline()).failure?.code).toBe("receipt_overdue");
	const head = j.head(r.id, deadline());
	if (!head) throw new Error("head");
	j.ack(selector(r, head.id), MAX_OFFERS * REOFFER_MS, deadline());
	expect(j.receiver(r.id, deadline()).failure).toBeNull();
	expect(j.ack(selector(r, head.id), MAX_OFFERS * REOFFER_MS, deadline()).advanced).toBe(false);
});

test("reservation is durable before native work, cooldown arbitrates presenters, uncertain keeps the row", () => {
	const { journal: j, r } = queued();
	const offer = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 10, deadline());
	if (!offer) throw new Error("offer");
	expect(offer).toMatchObject({ chat_id: chatId, batchId: j.head(r.id, deadline())?.id });
	expect(j.head(r.id, deadline())).toMatchObject({
		phase: "offered",
		offers: 1,
		offer: { offerId: offer.offer.offerId },
	});
	expect(j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 11, deadline())).toBeNull();
	expect(j.settle(offer, { kind: "uncertain" }, deadline())).toBe(true);
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "offered", offer: { uncertain: true } });
});

test("definitive rejection restores the exact pre-reservation snapshot including previous uncertainty", () => {
	const { journal: j, r } = queued();
	const first = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 10, deadline());
	if (!first) throw new Error("offer");
	j.settle(first, { kind: "rejected" }, deadline());
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
	const second = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 20, deadline());
	if (!second) throw new Error("offer");
	j.settle(second, { kind: "uncertain" }, deadline());
	const previous = j.head(r.id, deadline());
	const repeat = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 20 + REOFFER_MS, deadline());
	if (!repeat) throw new Error("repeat");
	j.settle(repeat, { kind: "rejected" }, deadline());
	expect(j.head(r.id, deadline())).toEqual(previous);
});

test("settlement after a preference transition leaves the offered head unchanged", () => {
	const { journal: j, r, a } = queued();
	const offer = j.reserve({ receiverId: r.id, fences: a, via: "hook" }, 20, deadline());
	if (!offer) throw new Error("Expected offer");
	j.enter(r.context_key, transition(j, r, "preference", { preference: "paused" }), deadline());
	const before = j.head(r.id, deadline());
	expect(j.settle(offer, { kind: "success", turnId: "stale" }, deadline())).toBe(false);
	expect(j.head(r.id, deadline())).toEqual(before);
});

test("selectors distinguish unknown, non-head, queued head and receipt-before-head", () => {
	const { journal: j, r, a } = queued();
	enqueue(j, r, a, 1);
	const rows = j.inbox(r.id, deadline());
	const first = rows[0];
	const second = rows[1];
	if (!first || !second) throw new Error("rows");
	expect(() => j.ack(selector(r, "unknown"), 1, deadline())).toThrow(
		expect.objectContaining({ code: "batch_unknown" }),
	);
	expect(() => j.ack(selector(r, second.id), 1, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	expect(() => j.ack(selector(r, first.id), 1, deadline())).toThrow(
		expect.objectContaining({ code: "batch_not_offered" }),
	);
	j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 2, deadline());
	j.ack(selector(r, first.id), 3, deadline());
	expect(j.ack(selector(r, first.id), 4, deadline()).advanced).toBe(false);
});

test("reply locks refuse ack and only their owner can release them, even after transition", () => {
	const { journal: j, r } = queued();
	const offer = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 1, deadline());
	if (!offer) throw new Error("offer");
	const lock = j.acquireReply(selector(r, offer.batchId), 2, deadline());
	expect(() => j.ack(selector(r, offer.batchId), 3, deadline())).toThrow(
		expect.objectContaining({ code: "reply_in_progress" }),
	);
	expect(j.releaseReply(r.id, offer.batchId, "wrong", deadline())).toBe(false);
	j.enter(r.context_key, transition(j, r, "preference", { preference: "paused" }), deadline());
	expect(j.releaseReply(r.id, offer.batchId, lock.owner, deadline())).toBe(true);
});

test("resolve requires the named head and maintenance owner, retry clears offers", () => {
	const { journal: j, r, a } = queued();
	const head = j.head(r.id, deadline());
	if (!head) throw new Error("head");
	expect(() => j.resolve(selector(r, head.id), a.owner, "retry", 1, deadline())).toThrow(
		expect.objectContaining({ code: "receiver_enabled" }),
	);
	const t = transition(j, r, "preference", { preference: "paused" });
	j.enter(r.context_key, t, deadline());
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	j.finalize(r.context_key, t.id, t.sourceRevision, 2, deadline());
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 3, deadline());
	expect(() => j.resolve(selector(r, "wrong"), lock.owner, "retry", 4, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	expect(() => j.resolve(selector(r, head.id), "wrong", "retry", 4, deadline())).toThrow(
		expect.objectContaining({ code: "receiver_locked" }),
	);
	j.resolve(selector(r, head.id), lock.owner, "retry", 4, deadline());
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0 });
});

test("continuation allows acknowledged batches, refuses an unacknowledged head, and exhausts its chain", () => {
	const { journal: j, r, a } = queued();
	for (let n = 1; n <= MAX_CONTINUATIONS; n++) enqueue(j, r, a, n);
	for (let n = 0; n < MAX_CONTINUATIONS; n++) {
		const offer = j.reserve(
			{
				receiverId: r.id,
				fences: fences(r),
				via: "hook",
				event: "Stop",
				continuation: { active: n > 0, chainId: "chain" },
			},
			n * REOFFER_MS,
			deadline(),
		);
		if (!offer) throw new Error("offer");
		expect(
			j.reserve(
				{
					receiverId: r.id,
					fences: fences(r),
					via: "hook",
					event: "Stop",
					continuation: { active: true, chainId: "chain" },
				},
				(n + 1) * REOFFER_MS,
				deadline(),
			),
		).toBeNull();
		j.ack(selector(r, offer.batchId), n * REOFFER_MS + 1, deadline());
	}
	expect(
		j.reserve(
			{
				receiverId: r.id,
				fences: fences(r),
				via: "hook",
				event: "Stop",
				continuation: { active: true, chainId: "chain" },
			},
			MAX_CONTINUATIONS * REOFFER_MS,
			deadline(),
		),
	).toBeNull();
	expect(
		j.reserve(
			{
				receiverId: r.id,
				fences: fences(r),
				via: "hook",
				event: "Stop",
				continuation: { active: false, chainId: "next" },
			},
			MAX_CONTINUATIONS * REOFFER_MS,
			deadline(),
		),
	).not.toBeNull();
});

test("manual receivers can resolve queued rows under a maintenance lock", () => {
	const { journal: j, r, a } = queued();
	const t = transition(j, r, "preference", { preference: "manual" });
	j.enter(r.context_key, t, deadline());
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	j.finalize(r.context_key, t.id, t.sourceRevision, 20, deadline());
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 21, deadline());
	const head = j.head(r.id, deadline());
	if (!head) throw new Error("head");
	expect(j.resolve(selector(r, head.id), lock.owner, "received", 22, deadline())).toMatchObject({
		action: "received",
		orphaned: false,
	});
});

test("orphaned Claude recovery permits another Claude context only without a live binding", () => {
	const { journal: j } = fixture();
	const r = selected(j, "claude:old", { endpoint: { harness: "claude", sessionId: "old" }, preference: "paused" });
	expect(j.validateRecovery({ ...selector(r, "unused"), contextKey: "claude:new" }, deadline()).orphaned).toBe(true);
	j.registerBinding(
		{ pid: 0, processStart: "unverifiable", contextKey: r.context_key, hookStart: "1" },
		1,
		deadline(),
	);
	expect(() => j.validateRecovery({ ...selector(r, "unused"), contextKey: "claude:new" }, deadline())).toThrow(
		expect.objectContaining({ code: "receiver_context_mismatch" }),
	);
});

test("channel ack selector errors precede stale action fences during a transition", () => {
	const { j, r, captured } = channelFixture();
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
	const { j, raw, r, captured } = channelFixture();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), captured);
	const a = { ...captured, owner: lock.owner, attemptId: "attempt", requested: [], staged: new Map() };
	baseline(j, r, a);
	enqueue(j, r, a);
	const c = j.connect(r.id, a, "claude", 7, deadline());
	if (!c) throw new Error("Expected connection");
	const f = { ...a, connectionGeneration: c.generation };
	const message = j.reserve({ receiverId: r.id, fences: f, via: "claude" }, 10, deadline());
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
	const input = { receiverId: r.id, fences: fences(r), via: "hook" as const };
	const first = j.reserve(input, 10, deadline());
	const next = j.reserve(input, 10 + REOFFER_MS, deadline());
	if (!first || !next) throw new Error("Expected reservations");
	expect(j.settle(first, { kind: "rejected" }, deadline())).toBe(false);
	expect(j.head(r.id, deadline())?.offer?.offerId).toBe(next.offer.offerId);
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
