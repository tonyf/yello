import { expect, test } from "bun:test";
import { MAX_CONTENT_CHARS, MAX_CONTINUATIONS, MAX_OFFERS, REOFFER_MS } from "./constants";
import {
	attempt,
	baseline,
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
			j.reserve(
				{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
				n * REOFFER_MS,
				deadline(),
			),
		).not.toBeNull();
	expect(
		j.reserve(
			{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
			MAX_OFFERS * REOFFER_MS,
			deadline(),
		),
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
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	expect(j.head(r.id, deadline())).toMatchObject({
		phase: "offered",
		offers: 1,
		offer: { offerId: offer.offer.offerId },
	});
	expect(
		j.reserve({ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" }, 11, deadline()),
	).toBeNull();
	expect(j.settle(offer, { kind: "uncertain" }, deadline())).toBe(true);
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "offered", offer: { uncertain: true } });
});

test("definitive rejection restores the exact pre-reservation snapshot including previous uncertainty", () => {
	const { journal: j, r } = queued();
	const first = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!first) throw new Error("offer");
	j.rollback(first, deadline());
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
	const second = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		20,
		deadline(),
	);
	if (!second) throw new Error("offer");
	j.settle(second, { kind: "uncertain" }, deadline());
	const previous = j.head(r.id, deadline());
	const repeat = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		20 + REOFFER_MS,
		deadline(),
	);
	if (!repeat) throw new Error("repeat");
	j.rollback(repeat, deadline());
	expect(j.head(r.id, deadline())).toEqual(previous);
});

test.each([
	"owner loss",
	"preference transition",
	"ack",
	"resolve",
	"rollback then transfer",
	"connection replacement",
] as const)("settle is a no-op after %s", (change) => {
	const { journal: j, r, a } = queued();
	const connection = j.connect(r.id, a, "codex", 11, deadline());
	if (!connection) throw new Error("connection");
	const offer = j.reserve(
		{
			receiverId: r.id,
			fences: { ...a, connectionGeneration: connection.generation },
			via: "codex",
			render: () => "content",
		},
		20,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	if (change === "owner loss") j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	if (change === "connection replacement") j.connect(r.id, a, "codex", 21, deadline());
	if (change === "ack") j.ack(selector(r, offer.batchId), 21, deadline());
	if (change === "preference transition") {
		const t = transition(j, r, "preference", { preference: "paused" });
		j.enter(r.context_key, t, deadline());
	}
	if (change === "resolve") {
		const t = transition(j, r, "preference", { preference: "paused" });
		j.enter(r.context_key, t, deadline());
		j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		j.finalize(r.context_key, t.id, t.sourceRevision, 22, deadline());
		const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 23, deadline());
		j.resolve(selector(r, offer.batchId), lock.owner, "received", 24, deadline());
	}
	if (change === "rollback then transfer") {
		j.rollback(offer, deadline());
		const to = selected(j, "codex:two");
		j.route({ contextKey: r.context_key, revision: r.assignment_revision, chatId, to: to.id }, deadline());
	}
	const before = j.statusInputs(deadline());
	expect(j.settle(offer, { kind: "success", turnId: "stale" }, deadline())).toBe(false);
	expect(j.statusInputs(deadline())).toEqual(before);
});

test("content_too_large does not reserve or consume budget", () => {
	const { journal: j, r } = queued();
	expect(() =>
		j.reserve(
			{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "x".repeat(MAX_CONTENT_CHARS + 1) },
			1,
			deadline(),
		),
	).toThrow(expect.objectContaining({ code: "content_too_large" }));
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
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
	j.reserve({ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" }, 2, deadline());
	j.ack(selector(r, first.id), 3, deadline());
	expect(j.ack(selector(r, first.id), 4, deadline()).advanced).toBe(false);
});

test("reply locks refuse ack and only their owner can release them, even after transition", () => {
	const { journal: j, r } = queued();
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		1,
		deadline(),
	);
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
				render: () => "content",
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
					render: () => "content",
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
				render: () => "content",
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
				render: () => "content",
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

test("reserve returns the selected head chat_id with its durable reservation", () => {
	const { journal: j, r } = queued();
	const reservation = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		20,
		deadline(),
	);
	expect(reservation).toMatchObject({ chat_id: chatId, batchId: j.head(r.id, deadline())?.id, content: "content" });
});
