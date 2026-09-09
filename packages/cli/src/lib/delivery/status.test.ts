import { expect, test } from "bun:test";
import { MAX_OFFERS, OUTPUT_RESERVE_MS, REOFFER_MS, STREAM_FRESH_MS } from "./constants";
import { attempt, baseline, deadline, enqueue, fences, fixture, selected, transition } from "./fixtures/journal";
import { deriveState, receiverView, type StatusEvidence } from "./status";
import type { ReceiverState } from "./types";

function evidence(): StatusEvidence {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	const c = j.connect(r.id, a, "codex", 100, deadline());
	if (!c) throw new Error("Expected connection");
	raw.query("UPDATE connection SET verified_at=100 WHERE receiver_id=?").run(r.id);
	raw.query("UPDATE receiver SET scan_at=100 WHERE id=?").run(r.id);
	const input = j.statusInputs(deadline())[0];
	if (!input) throw new Error("Expected input");
	return { ...input, hooks: { installed: true, configPath: "/hooks.json" }, bindingCurrent: true, now: 100 };
}

const cases: { name: string; change: (input: StatusEvidence) => void; state: ReceiverState; code?: string }[] = [
	{
		name: "pending wins over paused, disabled and failure",
		state: "pending",
		code: "identity_switch_pending",
		change(input) {
			if (!input.assignment) throw new Error("Expected assignment");
			input.assignment = {
				...input.assignment,
				preference: "paused",
				state: "transitioning",
				transition: {
					id: "transition",
					sourceRevision: input.assignment.revision,
					sourceReceiverId: input.receiver.id,
					kind: "preference",
					startedAt: 10,
					target: {
						serverUrl: input.receiver.server_url,
						identityId: input.receiver.identity_id,
						runtimeId: input.receiver.runtime_id,
						handle: input.receiver.handle,
						preference: "paused",
						endpoint: input.receiver.endpoint,
						replay: false,
					},
				},
			};
			input.receiver.enabled = 0;
		},
	},
	{
		name: "paused is offline",
		state: "offline",
		change(input) {
			if (input.assignment) input.assignment.preference = "paused";
			input.receiver.enabled = 0;
		},
	},
	{
		name: "manual is offline",
		state: "offline",
		change(input) {
			if (input.assignment) input.assignment.preference = "manual";
		},
	},
	{
		name: "disabled without failure needs attention",
		state: "needs_attention",
		change(input) {
			input.receiver.enabled = 0;
		},
	},
	{
		name: "current epoch failure needs attention",
		state: "needs_attention",
		code: "delivery_unavailable",
		change(input) {
			input.receiver.failure = {
				code: "delivery_unavailable",
				message: "retry",
				at: 90,
				endpointEpoch: input.receiver.endpoint_epoch,
				subsystem: "ingest",
			};
		},
	},
	{ name: "fully verified, fresh connection is ready", state: "ready", change() {} },
	{
		name: "unverified push is connecting",
		state: "connecting",
		code: "push_unverified",
		change(input) {
			if (input.connection) input.connection.verified_at = null;
		},
	},
	{
		name: "missing binding is channel_unbound",
		state: "connecting",
		code: "channel_unbound",
		change(input) {
			input.receiver.endpoint = { harness: "claude", sessionId: "one" };
			input.bindingCurrent = false;
		},
	},
	{
		name: "unsupported push is connecting with diagnostic",
		state: "connecting",
		code: "codex_push_unsupported",
		change(input) {
			input.receiver.push_unsupported = 1;
			if (input.connection) input.connection.verified_at = null;
		},
	},
	{
		name: "installed hooks without owner are turn boundary",
		state: "turn_boundary",
		change(input) {
			input.lock = null;
		},
	},
	{
		name: "no owner or hooks needs setup",
		state: "needs_setup",
		change(input) {
			input.lock = null;
			input.hooks.installed = false;
		},
	},
];

test.each(cases)("§13 $name", ({ change, state, code }) => {
	const input = evidence();
	change(input);
	const before = structuredClone(input);
	const result = deriveState(input);
	expect(result.state).toBe(state);
	expect(result.code).toBe(code);
	if (state === "pending") expect(result.pending).toEqual({ transitionId: "transition", ageMs: 90 });
	expect(input).toEqual(before);
});

test.each([
	"baseline",
	"epoch",
	"revision",
	"owner",
	"scan",
	"binding",
	"dead lock",
	"unknown lock",
])("ready requires current %s", (missing) => {
	const input = evidence();
	if (missing === "baseline") input.receiver.baseline_at = null;
	if (missing === "epoch" && input.connection) input.connection.endpoint_epoch++;
	if (missing === "revision" && input.connection) input.connection.assignment_revision = "old";
	if (missing === "owner" && input.connection) input.connection.owner = "old";
	if (missing === "scan") input.now += STREAM_FRESH_MS + 1;
	if (missing === "binding") input.bindingCurrent = false;
	if (missing === "dead lock" && input.lock) input.lock.alive = "dead";
	if (missing === "unknown lock" && input.lock) input.lock.alive = "unknown";
	expect(deriveState(input).state).not.toBe("ready");
});

test.each([
	{ offers: 1, age: REOFFER_MS - 1, state: "awaiting_receipt", due: undefined },
	{ offers: 1, age: REOFFER_MS, state: "awaiting_receipt", due: true },
	{ offers: MAX_OFFERS, age: REOFFER_MS - 1, state: "awaiting_receipt", due: undefined },
	{ offers: MAX_OFFERS, age: REOFFER_MS, state: "needs_attention", due: undefined },
])("§13 offered head with $offers offers and age $age", ({ offers, age, state, due }) => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 100, deadline());
	raw.query("UPDATE inbox SET offers=? WHERE receiver_id=?").run(offers, r.id);
	const input = j.statusInputs(deadline())[0];
	if (!input) throw new Error("Expected input");
	const result = deriveState({
		...input,
		now: 100 + age,
		bindingCurrent: true,
		hooks: { installed: true, configPath: "/hooks" },
	});
	expect(result.state).toBe(state);
	expect(result.reofferDue).toBe(due);
	if (state === "needs_attention") expect(result.code).toBe("receipt_overdue");
});

test("old epoch failure is lastFailure and does not change readiness", () => {
	const input = evidence();
	input.receiver.failure = {
		code: "old",
		message: "old",
		subsystem: "push",
		endpointEpoch: input.receiver.endpoint_epoch - 1,
		at: 1,
	};
	expect(deriveState(input)).toEqual({ state: "ready", lastFailure: input.receiver.failure });
});

test("historical receivers are offline with null preference and retain head, failure and lock diagnostics", () => {
	const input = evidence();
	if (!input.assignment) throw new Error("Expected assignment");
	input.assignment = { ...input.assignment, receiver_id: "another" };
	input.receiver.failure = {
		code: "old",
		message: "old",
		subsystem: "push",
		endpointEpoch: input.receiver.endpoint_epoch,
		at: 1,
	};
	const view = receiverView(input, input.hooks, input.now);
	expect(view).toMatchObject({
		state: "offline",
		selected: false,
		preference: null,
		lastFailure: input.receiver.failure,
		lock: { role: "worker" },
	});
	expect(view.connection?.verified).toBe(false);
});

test("receiver view displays offeredAt and older-epoch failure after pause", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 100, deadline());
	j.failure(
		r.id,
		a,
		{ code: "before-pause", message: "old", subsystem: "push", endpointEpoch: r.endpoint_epoch, at: 1 },
		false,
		deadline(),
	);
	const t = transition(j, r, "preference", { preference: "paused" });
	j.enter(r.context_key, t, deadline());
	j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	j.finalize(r.context_key, t.id, t.sourceRevision, 200, deadline());
	const input = j.statusInputs(deadline())[0];
	if (!input) throw new Error("Expected input");
	expect(receiverView(input)).toMatchObject({
		selected: true,
		state: "offline",
		preference: "paused",
		head: { offers: 1, offeredAt: 100 },
		lastFailure: { code: "before-pause" },
	});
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
