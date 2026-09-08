import { expect, test } from "bun:test";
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
	selected,
	selector,
	transition,
} from "./fixtures/journal";
import { processIdentity } from "./process-identity";
import type { Transition } from "./types";

test("initial null-source enter/finalize keeps the receiver link invariant and refuses stale callers", () => {
	const { journal: j } = fixture();
	const target: Transition = {
		id: "initial",
		kind: "identity",
		sourceRevision: null,
		sourceReceiverId: null,
		startedAt: 1,
		target: {
			serverUrl: "https://a.test",
			identityId: "identity",
			runtimeId: "runtime",
			handle: "owner/a",
			preference: "auto",
			endpoint: { harness: "codex", threadId: "one", socketPath: null },
			replay: false,
		},
	};
	const entered = j.enter("codex:one", target, deadline());
	expect(entered?.state).toBe("transitioning");
	if (!entered?.receiver_id) throw new Error("receiver");
	expect(j.receiver(entered.receiver_id, deadline())).toMatchObject({
		enabled: 0,
		context_key: "codex:one",
		identity_id: "identity",
		server_url: "https://a.test",
	});
	expect(j.finalize("codex:one", "stale", null, 2, deadline())).toBeNull();
	expect(j.finalize("codex:one", "initial", "wrong", 2, deadline())).toBeNull();
	expect(j.finalize("codex:one", "initial", null, 2, deadline())?.assignment?.state).toBe("active");
	expect(j.finalize("codex:one", "initial", null, 2, deadline())).toBeNull();
});

test("explicit initial assignment stays manual and creates no receiver or routes", () => {
	const { journal: j } = fixture();
	const t: Transition = {
		id: "explicit",
		kind: "identity",
		sourceRevision: null,
		sourceReceiverId: null,
		startedAt: 1,
		target: {
			serverUrl: "https://a.test",
			identityId: "identity",
			runtimeId: "runtime",
			handle: "owner/a",
			preference: "manual",
			endpoint: null,
			replay: false,
		},
	};
	j.enter("explicit:one", t, deadline());
	expect(j.finalize("explicit:one", t.id, null, 2, deadline())?.assignment?.receiver_id).toBeNull();
	expect(j.statusInputs(deadline())).toEqual([]);
});

test("enter CAS refuses a stale source revision without mutation", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const t = transition(j, r, "runtime", { runtimeId: "new-runtime" });
	expect(() => j.enter(r.context_key, { ...t, sourceRevision: "stale" }, deadline())).toThrow(
		expect.objectContaining({ code: "assignment_changed" }),
	);
	expect(j.assignment(r.context_key, deadline())?.state).toBe("active");
});

test("pending disable updates the persisted target without changing its CAS identity", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const t = transition(j, r, "runtime", { runtimeId: "replacement" });
	j.enter(r.context_key, t, deadline());
	j.pendingDisable(r.context_key, 11, deadline());
	expect(j.finalize(r.context_key, t.id, t.sourceRevision, 12, deadline())?.assignment).toMatchObject({
		preference: "paused",
		runtime_id: "replacement",
	});
	expect(j.receiver(r.id, deadline()).enabled).toBe(0);
});

test("auto to paused and back retains offered rows and revision, while manual refuses them", () => {
	const { journal: j } = fixture();
	let r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offered = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		20,
		deadline(),
	);
	if (!offered) throw new Error("offer");
	const head = j.head(r.id, deadline());
	expect(() => j.enter(r.context_key, transition(j, r, "preference", { preference: "manual" }), deadline())).toThrow(
		expect.objectContaining({ code: "receiver_batch_pending" }),
	);
	for (const preference of ["paused", "auto"] as const) {
		const t = transition(j, r, "preference", { preference });
		j.enter(r.context_key, t, deadline());
		j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		j.finalize(r.context_key, t.id, t.sourceRevision, 21, deadline());
		expect(j.head(r.id, deadline())).toEqual(head);
		expect(j.receiver(r.id, deadline()).assignment_revision).toBe(r.assignment_revision);
		r = j.receiver(r.id, deadline());
	}
	expect(j.ack(selector(r, offered.batchId), 22, deadline()).advanced).toBe(true);
});

test.each(["identity", "runtime", "endpoint"] as const)("%s transition refuses offered rows", (kind) => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	j.reserve({ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" }, 20, deadline());
	expect(() => j.enter(r.context_key, transition(j, r, kind, {}), deadline())).toThrow(
		expect.objectContaining({ code: "receiver_batch_pending" }),
	);
});

test("A to B to A keeps checkpoints and queue and bumps epoch; server change selects another receiver", () => {
	const { journal: j } = fixture();
	const a = selected(j);
	const owner = attempt(j, a);
	baseline(j, a, owner);
	enqueue(j, a, owner);
	j.releaseEndpoint(a.endpoint_key, owner.owner, deadline());
	const b = transition(j, a, "identity", { identityId: "identity-b" });
	j.enter(a.context_key, b, deadline());
	const bAssignment = j.finalize(a.context_key, b.id, b.sourceRevision, 20, deadline())?.assignment;
	if (!bAssignment?.receiver_id) throw new Error("B");
	const br = j.receiver(bAssignment.receiver_id, deadline());
	const back = transition(j, br, "identity", { identityId: a.identity_id });
	j.enter(a.context_key, back, deadline());
	j.finalize(a.context_key, back.id, back.sourceRevision, 21, deadline());
	expect(j.assignment(a.context_key, deadline())?.receiver_id).toBe(a.id);
	expect(j.head(a.id, deadline())?.seq).toBe(1);
	expect(j.checkpoints(a.id, deadline()).checkpoints[0]?.position).toBe("1");
	expect(j.receiver(a.id, deadline()).endpoint_epoch).toBeGreaterThan(a.endpoint_epoch);
	const server = transition(j, j.receiver(a.id, deadline()), "identity", { serverUrl: "https://other.test" });
	j.enter(a.context_key, server, deadline());
	j.finalize(a.context_key, server.id, server.sourceRevision, 22, deadline());
	expect(j.assignment(a.context_key, deadline())?.receiver_id).not.toBe(a.id);
	expect(j.head(a.id, deadline())?.seq).toBe(1);
});

test("handle refresh changes assignment and receiver metadata without revision or epoch changes", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	j.refreshHandle(r.context_key, r.assignment_revision, r.identity_id, r.runtime_id, "renamed/agent", 10, deadline());
	expect(j.assignment(r.context_key, deadline())).toMatchObject({
		handle: "renamed/agent",
		revision: r.assignment_revision,
	});
	expect(j.receiver(r.id, deadline())).toMatchObject({ handle: "renamed/agent", endpoint_epoch: r.endpoint_epoch });
});

test("enabled endpoint collision finalizes with effective paused preference", () => {
	const { journal: j } = fixture();
	const first = selected(j);
	const second = selected(j, "codex:two", { endpoint: first.endpoint });
	expect(second.enabled).toBe(0);
	expect(j.assignment(second.context_key, deadline())?.preference).toBe("paused");
	const t = transition(j, second, "preference", { preference: "auto" });
	j.enter(second.context_key, t, deadline());
	expect(j.finalize(second.context_key, t.id, t.sourceRevision, 20, deadline())?.endpointBusy).toBe(true);
});

test("live endpoint holder prevents finalize and owner-token release survives transition", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const t = transition(j, r, "runtime", { runtimeId: "new" });
	j.enter(r.context_key, t, deadline());
	expect(j.finalize(r.context_key, t.id, t.sourceRevision, 20, deadline())).toBeNull();
	expect(j.releaseEndpoint(r.endpoint_key, "wrong", deadline())).toBe(false);
	expect(j.releaseEndpoint(r.endpoint_key, a.owner, deadline())).toBe(true);
	expect(j.finalize(r.context_key, t.id, t.sourceRevision, 21, deadline())).not.toBeNull();
});

test("binding registration orders numeric hook starts, handles equal-start ambiguity and same-context idempotence", () => {
	const { journal: j } = fixture();
	const a = selected(j, "claude:a", { endpoint: { harness: "claude", sessionId: "a" } });
	const b = selected(j, "claude:b", { endpoint: { harness: "claude", sessionId: "b" } });
	const processStart = processIdentity(process.pid);
	if (!processStart) throw new Error("identity");
	const instance = { pid: process.pid, processStart };
	expect(
		j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "9" }, 1, deadline())?.binding_revision,
	).toBe(1);
	const old = j.receiver(a.id, deadline());
	j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "9" }, 2, deadline());
	expect(j.receiver(a.id, deadline())).toEqual(old);
	expect(
		j.registerBinding({ ...instance, contextKey: b.context_key, hookStart: "10" }, 3, deadline())?.binding_revision,
	).toBe(2);
	expect(j.receiver(a.id, deadline())).toMatchObject({
		enabled: 0,
		endpoint_epoch: old.endpoint_epoch + 1,
		failure: { code: "claude_session_changed" },
	});
	expect(
		j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "9" }, 4, deadline())?.context_key,
	).toBe(b.context_key);
	expect(j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "10" }, 5, deadline())).toMatchObject({
		context_key: "",
		binding_revision: 3,
	});
	expect(j.receiver(b.id, deadline()).enabled).toBe(0);
	expect(
		j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "11" }, 6, deadline())?.context_key,
	).toBe(a.context_key);
	const epoch = j.receiver(a.id, deadline()).endpoint_epoch;
	j.registerBinding({ ...instance, contextKey: a.context_key, hookStart: "12" }, 7, deadline());
	expect(j.receiver(a.id, deadline()).endpoint_epoch).toBe(epoch + 1);
});

test("PID reuse has a distinct binding key", () => {
	const { journal: j } = fixture();
	j.registerBinding({ pid: 100, processStart: "old", contextKey: "claude:old", hookStart: "1" }, 1, deadline());
	j.registerBinding({ pid: 100, processStart: "new", contextKey: "claude:new", hookStart: "2" }, 2, deadline());
	expect(j.binding(100, "new", deadline())?.binding_revision).toBe(1);
	expect(j.binding(100, "old", deadline())?.context_key).toBe("claude:old");
});

test.todo("§11.3 quiesce sends SIGTERM then SIGKILL and awaits channel release (package 3)", () => {});
test.todo("§13 read-only commands derive pending status without finalizing (package 3)", () => {});
test.todo("§12.3 stale Claude environment cannot deliver without a registry binding (package 4)", () => {});

test("channel tool writes recheck their captured binding and epoch inside the transaction", () => {
	const { journal: j } = fixture();
	const r = selected(j, "claude:old", { endpoint: { harness: "claude", sessionId: "old" } });
	const start = processIdentity(process.pid);
	if (!start) throw new Error("process");
	const binding = j.registerBinding(
		{ pid: process.pid, processStart: start, contextKey: r.context_key, hookStart: "1" },
		1,
		deadline(),
	);
	if (!binding) throw new Error("binding");
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), {
		bindingRevision: binding.binding_revision,
		binding: { pid: process.pid, processStart: start },
	});
	const captured = {
		...fences(r),
		owner: lock.owner,
		bindingRevision: binding.binding_revision,
		binding: { pid: process.pid, processStart: start },
	};
	const a = { ...captured, attemptId: "attempt", requested: [], staged: new Map() };
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("offer");
	j.registerBinding(
		{ pid: process.pid, processStart: start, contextKey: "claude:new", hookStart: "2" },
		11,
		deadline(),
	);
	expect(() => j.ack(selector(r, offer.batchId), 12, deadline(), captured)).toThrow(
		expect.objectContaining({ code: "owner_stale" }),
	);
	expect(() => j.acquireReply(selector(r, offer.batchId), 12, deadline(), captured)).toThrow(
		expect.objectContaining({ code: "owner_stale" }),
	);
	expect(j.head(r.id, deadline())?.id).toBe(offer.batchId);
});

test.each([
	"runtime",
	"endpoint",
] as const)("successful %s transition preserves durable queue, checkpoints, receipts and continuation", (kind) => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	raw.query("INSERT INTO receipt VALUES (?,?,?,?,'0','1','digest',1,'ack')").run(r.id, "retained", chatId, generation);
	raw.query("INSERT INTO continuation VALUES (?, 'chain',1,?,'retained',1)").run(r.context_key, r.id);
	const before = {
		inbox: j.inbox(r.id, deadline()),
		receipts: j.receipts(r.id, deadline()),
		checkpoints: j.checkpoints(r.id, deadline()),
		chain: j.continuation(r.context_key, deadline()),
	};
	const target =
		kind === "runtime"
			? { runtimeId: "new-runtime" }
			: { endpoint: { harness: "codex" as const, threadId: "one", socketPath: "/tmp/new-codex.sock" } };
	const t = transition(j, r, kind, target);
	j.enter(r.context_key, t, deadline());
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const result = j.finalize(r.context_key, t.id, t.sourceRevision, 20, deadline());
	expect(result?.assignment?.receiver_id).toBe(r.id);
	const current = j.receiver(r.id, deadline());
	expect(current.assignment_revision).not.toBe(r.assignment_revision);
	expect(current.endpoint_epoch).toBeGreaterThan(r.endpoint_epoch);
	expect(current.enabled).toBe(1);
	if (kind === "runtime") expect(current.runtime_id).toBe("new-runtime");
	else expect(current.endpoint).toEqual(t.target.endpoint ?? current.endpoint);
	expect({
		inbox: j.inbox(r.id, deadline()),
		receipts: j.receipts(r.id, deadline()),
		checkpoints: j.checkpoints(r.id, deadline()),
		chain: j.continuation(r.context_key, deadline()),
	}).toEqual(before);
});

test("continuation remains pinned to the old acknowledged receiver through an identity transition", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const first = j.reserve(
		{
			receiverId: r.id,
			fences: fences(r),
			via: "hook",
			continuation: { active: false, chainId: "chain" },
			render: () => "content",
		},
		10,
		deadline(),
	);
	if (!first) throw new Error("Expected offer");
	j.ack(selector(r, first.batchId), 11, deadline());
	const oldChain = j.continuation(r.context_key, deadline());
	const t = transition(j, r, "identity", {
		identityId: "30000000-0000-4000-8000-000000000009",
		runtimeId: "new-runtime",
	});
	j.enter(r.context_key, t, deadline());
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const result = j.finalize(r.context_key, t.id, t.sourceRevision, 20, deadline());
	const id = result?.assignment?.receiver_id;
	if (!id) throw new Error("Expected receiver");
	expect(j.continuation(r.context_key, deadline())).toEqual(oldChain);
	const current = j.receiver(id, deadline());
	const next = attempt(j, current);
	baseline(j, current, next);
	const incoming = batch();
	incoming.messages = incoming.messages.map((message) => ({ ...message, toAgentId: current.identity_id }));
	j.record(id, next, { type: "batch", batch: incoming }, 30, deadline());
	const second = j.reserve(
		{
			receiverId: id,
			fences: fences(current),
			via: "hook",
			continuation: { active: true, chainId: "chain" },
			render: () => "content",
		},
		31,
		deadline(),
	);
	expect(second).not.toBeNull();
	expect(j.continuation(r.context_key, deadline())).toMatchObject({ blocks: 2, last_receiver_id: id });
});

test.each([
	"offer",
	"reply",
] as const)("reselecting a historical target with a live %s rolls finalization back", (obstruction) => {
	const { journal: j, raw } = fixture();
	const old = selected(j);
	const a = attempt(j, old);
	baseline(j, old, a);
	enqueue(j, old, a);
	const away = transition(j, old, "identity", {
		identityId: "30000000-0000-4000-8000-000000000009",
		runtimeId: "new-runtime",
	});
	j.enter(old.context_key, away, deadline());
	j.releaseEndpoint(old.endpoint_key, a.owner, deadline());
	const result = j.finalize(old.context_key, away.id, away.sourceRevision, 20, deadline());
	const id = result?.assignment?.receiver_id;
	if (!id) throw new Error("Expected receiver");
	const current = j.receiver(id, deadline());
	const head = j.head(old.id, deadline());
	if (!head) throw new Error("Expected head");
	if (obstruction === "offer")
		raw.query("UPDATE inbox SET phase='offered',offer=? WHERE receiver_id=?").run(
			JSON.stringify({ offerId: "old", via: "hook", at: 1, ...fences(old) }),
			old.id,
		);
	else {
		const start = processIdentity(process.pid);
		if (!start) throw new Error("Expected process identity");
		raw.query("INSERT INTO reply_lock VALUES (?,?,?,?,?,1)").run(old.id, head.id, "old", process.pid, start);
	}
	const back = transition(j, current, "identity", { identityId: old.identity_id, runtimeId: old.runtime_id });
	j.enter(current.context_key, back, deadline());
	const before = j.statusInputs(deadline());
	expect(() => j.finalize(current.context_key, back.id, back.sourceRevision, 30, deadline())).toThrow(
		expect.objectContaining({ code: "internal_error" }),
	);
	expect(j.statusInputs(deadline())).toEqual(before);
});
