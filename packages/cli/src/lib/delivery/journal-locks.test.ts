import { expect, test } from "bun:test";
import {
	attempt,
	baseline,
	channelFixture,
	deadline,
	enqueue,
	fences,
	fixture,
	selected,
	selector,
	transition,
} from "./fixtures/journal";

test("endpoint lock PID reuse is reclaimed and acquisition returns current receiver facts", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?)").run(
		r.endpoint_key,
		r.id,
		"worker",
		"previous",
		process.pid,
		"reused-start",
		1,
	);
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "worker", 2, deadline());
	expect(lock.owner).not.toBe("previous");
	expect(lock.receiver).toEqual(j.receiver(r.id, deadline()));
	expect(lock.assignment?.receiver_id).toBe(r.id);
});

test("unknown process identity is treated as a live endpoint holder", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?)").run(
		r.endpoint_key,
		r.id,
		"worker",
		"unknown",
		0,
		"unverifiable",
		1,
	);
	expect(() => j.acquireEndpoint(r.id, r.assignment_revision, "worker", 2, deadline())).toThrow(
		expect.objectContaining({ code: "receiver_locked" }),
	);
	expect(j.statusInputs(deadline())[0]?.lock?.alive).toBe("unknown");
});

test("endpointLock reads the exact owner row and observes owner-token release", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 1, deadline());
	expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({
		owner: lock.owner,
		receiver_id: r.id,
		role: "maintenance",
	});
	expect(j.releaseEndpoint(r.endpoint_key, "wrong", deadline())).toBe(false);
	expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({
		owner: lock.owner,
		receiver_id: r.id,
		role: "maintenance",
	});
	expect(j.releaseEndpoint(r.endpoint_key, lock.owner, deadline())).toBe(true);
	expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
});
test.each([
	"revision",
	"tuple",
] as const)("paused channel actions reject stale binding %s without endpoint ownership", (field) => {
	const { j, r, captured } = channelFixture();
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve({ receiverId: r.id, fences: captured, via: "hook" }, 10, deadline());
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
	const { j, raw, r, captured } = channelFixture();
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

test.each(["dead", "unknown"] as const)("reply recovery handles a %s process without trusting PID alone", (state) => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 10, deadline());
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
