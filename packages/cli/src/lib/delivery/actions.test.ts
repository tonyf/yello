import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { CliError } from "@/lib/json-output";
import { codexContext } from "@/lib/session-context";
import { openSessions, type Selection } from "@/lib/session-store";
import { acknowledgeEvent, validateAction } from "./actions";
import type { DeliveryFailure } from "./errors";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const T0 = 1_700_000_000_000;
const generation = "2026-01-01T00:00:00.000Z";
const serverUrl = "https://example.test";

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "yello-actions-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const sessions = openSessions(join(root, "receivers.sqlite"));
	cleanup.push(() => sessions.close());
	const store = sessions.receivers;
	const context = codexContext("thread-a");
	const selection: Selection = {
		context,
		serverUrl,
		identityId: randomUUID(),
		runtimeId: randomUUID(),
		handle: "owner/a",
		endpoint: { harness: "codex", threadId: "thread-a", socketPath: join(root, "codex.sock") },
	};
	const { assignment, initialization } = sessions.select(selection);
	if (!assignment.receiverId || !initialization) throw new Error("Expected a fresh receiver");
	const id = assignment.receiverId;
	const chatId = randomUUID();
	const record = (event: DeliveryStreamEvent, now: number) =>
		store.recordStreamEvent(id, initialization.owner, event, now);
	record({ type: "hello", identityId: selection.identityId, runtimeId: selection.runtimeId }, T0);
	record({ type: "source", source: { chatId, generation, position: "0" } }, T0 + 1);
	record({ type: "initialized" }, T0 + 2);
	let next = 0;
	/** Queues one message and returns the new event's ID. */
	const deliver = () => {
		const position = next++;
		const batch: DeliveryBatch = {
			source: { chatId, generation },
			start: String(position),
			end: String(position + 1),
			tail: String(position + 1),
			messages: [
				{
					position: String(position),
					messageId: `m-${position}`,
					fromAgentId: randomUUID(),
					toAgentId: selection.identityId,
					createdAt: "2026-01-01T00:00:01Z",
				},
			],
		};
		record({ type: "batch", batch }, T0 + 10 + position);
		const row = sessions.database.handle
			.query<{ id: string }, [string]>("SELECT id FROM inbox WHERE receiver_id=? ORDER BY rowid DESC LIMIT 1")
			.get(id);
		if (!row) throw new Error("Expected a queued event");
		return row.id;
	};
	const selector = { receiverId: id, revision: assignment.revision };
	return { sessions, store, id, context, selection, assignment, selector, deliver, release: initialization.release };
}
function failure(operation: () => unknown) {
	try {
		operation();
	} catch (error) {
		return error;
	}
	throw new Error("Expected the operation to throw");
}
function code(operation: () => unknown) {
	const error = failure(operation);
	expect(error).toBeInstanceOf(CliError);
	return (error as CliError).code;
}
function probe(f: ReturnType<typeof fixture>, connectionGeneration: string, now: number) {
	f.store.connected(f.id, connectionGeneration, now);
	f.store.ensureProbe(f.id, now + 1);
	const head = f.store.head(f.id);
	if (head?.kind !== "probe") throw new Error("Expected a probe head");
	f.store.offered(f.id, head.id, { via: "codex", at: now + 2 });
	return head;
}

test("acknowledging the offered head advances the queue once and repeats idempotently", () => {
	const f = fixture();
	const first = f.deliver();
	const second = f.deliver();
	expect(code(() => acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 20))).toBe(
		"receiver_batch_mismatch",
	);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	expect(code(() => acknowledgeEvent(f.store, f.id, second, f.selector, f.context, T0 + 21))).toBe(
		"receiver_batch_mismatch",
	);
	expect(code(() => acknowledgeEvent(f.store, f.id, randomUUID(), f.selector, f.context, T0 + 21))).toBe(
		"receiver_batch_mismatch",
	);
	expect(acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 21)).toEqual({
		acknowledged: true,
		advanced: true,
	});
	expect(f.store.head(f.id)).toMatchObject({ id: second, phase: "queued" });
	expect(acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 22)).toEqual({
		acknowledged: true,
		advanced: false,
	});
	expect(f.store.head(f.id)?.id).toBe(second);
	// The revision is optional in a selector; the receiver ID is not.
	f.store.offered(f.id, second, { via: "hook", at: T0 + 23 });
	expect(acknowledgeEvent(f.store, f.id, second, { receiverId: f.id }, f.context, T0 + 24).advanced).toBe(true);
	expect(f.store.head(f.id)).toBeNull();
});

test("the selector must name this receiver, its current revision and the assigned context", () => {
	const f = fixture();
	const first = f.deliver();
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	expect(validateAction(f.store, f.id, f.selector, f.context).id).toBe(f.id);
	const rejected = [
		{ ...f.selector, receiverId: randomUUID() },
		{ revision: f.assignment.revision },
		{ ...f.selector, revision: randomUUID() },
		{},
	];
	for (const selector of rejected) {
		expect(code(() => validateAction(f.store, f.id, selector, f.context))).toBe("assignment_changed");
		expect(code(() => acknowledgeEvent(f.store, f.id, first, selector, f.context, T0 + 21))).toBe(
			"assignment_changed",
		);
	}
	expect(code(() => acknowledgeEvent(f.store, f.id, first, f.selector, codexContext("thread-b"), T0 + 21))).toBe(
		"assignment_changed",
	);
	expect(code(() => validateAction(f.store, randomUUID(), f.selector, f.context))).toBe("receiver_not_found");
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "offered" });

	// A paused receiver still accepts receipts: pausing does not change the assignment.
	f.store.disable(f.id, { state: "paused" });
	expect(acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 22).advanced).toBe(true);
});

test("without an explicit context the caller's environment must resolve to the assigned context", () => {
	const f = fixture();
	const first = f.deliver();
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	const saved = { ...process.env };
	cleanup.push(() => {
		for (const name of ["YELLO_NATIVE_CONTEXT", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "YELLO_AGENT_SESSION"])
			if (saved[name] === undefined) delete process.env[name];
			else process.env[name] = saved[name];
	});
	delete process.env.YELLO_NATIVE_CONTEXT;
	delete process.env.CLAUDE_CODE_SESSION_ID;
	delete process.env.YELLO_AGENT_SESSION;
	delete process.env.CODEX_THREAD_ID;
	expect((failure(() => acknowledgeEvent(f.store, f.id, first, f.selector)) as { code: string }).code).toBe(
		"session_context_required",
	);
	process.env.CODEX_THREAD_ID = "thread-b";
	expect(code(() => acknowledgeEvent(f.store, f.id, first, f.selector))).toBe("assignment_changed");
	process.env.CODEX_THREAD_ID = "thread-a";
	expect(acknowledgeEvent(f.store, f.id, first, f.selector, undefined, T0 + 21).advanced).toBe(true);
});

test("a stale selector cannot acknowledge after the assignment changed", () => {
	const f = fixture();
	const first = f.deliver();
	const second = f.deliver();
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	f.release();
	// Rotation is fenced while the batch is offered, so the receipt still works with the current selector.
	expect(code(() => f.sessions.select({ ...f.selection, runtimeId: randomUUID() }))).toBe("identity_switch_pending");
	f.store.requeue(f.id, first);
	const rotated = f.sessions.select({ ...f.selection, runtimeId: randomUUID() });
	f.store.offered(f.id, first, { via: "hook", at: T0 + 21 });
	expect(code(() => acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 22))).toBe(
		"assignment_changed",
	);
	const current = { receiverId: f.id, revision: rotated.assignment.revision };
	expect(acknowledgeEvent(f.store, f.id, first, current, f.context, T0 + 22).advanced).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ id: second, assignmentRevision: rotated.assignment.revision });

	f.sessions.select({ ...f.selection, identityId: randomUUID(), runtimeId: randomUUID(), preference: "manual" });
	expect(code(() => validateAction(f.store, f.id, current, f.context))).toBe("assignment_changed");
	expect(code(() => acknowledgeEvent(f.store, f.id, second, current, f.context, T0 + 23))).toBe("assignment_changed");
	expect(f.store.head(f.id)?.id).toBe(second);
});

test("a probe receipt must carry the connection generation it proves", () => {
	const f = fixture();
	const head = probe(f, "gen-1", T0 + 20);
	const missing = failure(() =>
		acknowledgeEvent(f.store, f.id, head.id, f.selector, f.context, T0 + 23),
	) as DeliveryFailure;
	expect(missing.code).toBe("connection_changed");
	expect(missing.message).toMatch(/connectionGeneration/);
	expect(f.store.head(f.id)).toMatchObject({ id: head.id, phase: "offered" });
	expect(
		code(() =>
			acknowledgeEvent(f.store, f.id, head.id, { ...f.selector, connectionGeneration: "gen-0" }, f.context, T0 + 23),
		),
	).toBe("connection_changed");
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	const receipt = { ...f.selector, connectionGeneration: "gen-1" };
	expect(validateAction(f.store, f.id, receipt, f.context).id).toBe(f.id);
	expect(acknowledgeEvent(f.store, f.id, head.id, receipt, f.context, T0 + 24)).toEqual({
		acknowledged: true,
		advanced: true,
	});
	expect(f.store.connection(f.id)?.verifiedAt).toBe(T0 + 24);
	expect(acknowledgeEvent(f.store, f.id, head.id, receipt, f.context, T0 + 25).advanced).toBe(false);
	// A message receipt may name the live connection, but never another one.
	const first = f.deliver();
	f.store.offered(f.id, first, { via: "codex", at: T0 + 26 });
	expect(
		code(() => acknowledgeEvent(f.store, f.id, first, { ...f.selector, connectionGeneration: "gen-0" }, f.context)),
	).toBe("connection_changed");
	expect(acknowledgeEvent(f.store, f.id, first, receipt, f.context, T0 + 27).advanced).toBe(true);
});

test("a receipt for an old native connection is rejected after a reconnect", () => {
	const f = fixture();
	const stale = probe(f, "gen-1", T0 + 20);
	const old = { ...f.selector, connectionGeneration: "gen-1" };
	f.store.disconnect(f.id);
	expect(code(() => acknowledgeEvent(f.store, f.id, stale.id, old, f.context, T0 + 23))).toBe("connection_changed");
	expect(f.store.head(f.id)?.id).toBe(stale.id);
	const fresh = probe(f, "gen-2", T0 + 24);
	expect(fresh.id).not.toBe(stale.id);
	expect(code(() => validateAction(f.store, f.id, old, f.context))).toBe("connection_changed");
	expect(code(() => acknowledgeEvent(f.store, f.id, fresh.id, old, f.context, T0 + 27))).toBe("connection_changed");
	expect(code(() => acknowledgeEvent(f.store, f.id, stale.id, old, f.context, T0 + 27))).toBe("connection_changed");
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	const current = { ...f.selector, connectionGeneration: "gen-2" };
	expect(code(() => acknowledgeEvent(f.store, f.id, stale.id, current, f.context, T0 + 28))).toBe(
		"receiver_batch_mismatch",
	);
	expect(acknowledgeEvent(f.store, f.id, fresh.id, current, f.context, T0 + 28).advanced).toBe(true);
	expect(f.store.connection(f.id)).toMatchObject({ generation: "gen-2", active: true, verifiedAt: T0 + 28 });
});

test("a receipt waits for a reply in progress", () => {
	const f = fixture();
	const first = f.deliver();
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	const reply = f.store.acquireReply(f.id);
	const error = failure(() =>
		acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 21),
	) as DeliveryFailure;
	expect(error.code).toBe("reply_in_progress");
	expect(error.disposition).toBe("retry");
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "offered" });
	reply.release();
	expect(acknowledgeEvent(f.store, f.id, first, f.selector, f.context, T0 + 22).advanced).toBe(true);
});
