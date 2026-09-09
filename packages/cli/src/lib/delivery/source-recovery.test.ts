import { expect, test } from "bun:test";
import type { StreamClient } from "./client";
import {
	attempt,
	baseline,
	chatId,
	deadline,
	enqueue,
	fixture,
	generation,
	identityId,
	runtimeId,
	selected,
	selector,
	transition,
} from "./fixtures/journal";
import { processIdentity } from "./process-identity";
import { recoverSource, resolveBatch } from "./source-recovery";

function setup(context = "codex:one") {
	const f = fixture();
	const r = selected(
		f.journal,
		context,
		context.startsWith("claude:") ? { endpoint: { harness: "claude", sessionId: context.slice(7) } } : {},
	);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	f.raw.run("UPDATE receiver SET enabled=0 WHERE id=?", [r.id]);
	return { ...f, r, options: { contextKey: context, deadline: deadline() } };
}

test("forget-source removes the owned checkpoint and queued rows", async () => {
	const f = setup();
	expect(await recoverSource(f.journal, { receiverId: f.r.id, chatId, resetToTail: false }, f.options)).toEqual({
		chatId,
		action: "removed",
	});
	expect(f.journal.inbox(f.r.id, deadline())).toEqual([]);
	expect(f.journal.checkpoints(f.r.id, deadline()).checkpoints).toEqual([]);
	expect(f.journal.endpointLock(f.r.endpoint_key, deadline())).toBeNull();
});

test("forget-source ignores a reply in progress on another chat", async () => {
	const f = setup();
	const head = f.journal.head(f.r.id, deadline());
	if (!head) throw new Error("Missing head");
	f.raw.run("INSERT INTO reply_lock VALUES (?,?,?,?,?,?)", [
		f.r.id,
		head.id,
		"owner",
		process.pid,
		processIdentity(process.pid),
		Date.now(),
	]);
	f.raw.run("INSERT INTO source VALUES (?,?,?,?)", [f.r.id, "other-chat", generation, "0"]);
	expect(
		await recoverSource(f.journal, { receiverId: f.r.id, chatId: "other-chat", resetToTail: false }, f.options),
	).toEqual({ chatId: "other-chat", action: "removed" });
	await expect(
		recoverSource(f.journal, { receiverId: f.r.id, chatId, resetToTail: false }, f.options),
	).rejects.toMatchObject({ code: "reply_in_progress" });
});

test("forget-source reset-to-tail uses an identity-wide handshake", async () => {
	const f = setup();
	let request: unknown;
	const client: StreamClient = {
		subscribe() {
			throw new Error("Unexpected");
		},
		async handshake(input) {
			request = input;
			return {
				hello: { type: "hello", identityId, runtimeId },
				sources: [{ chatId, generation: "new", position: "42" }],
			};
		},
	};
	expect(
		await recoverSource(f.journal, { receiverId: f.r.id, chatId, resetToTail: true }, { ...f.options, client }),
	).toEqual({ chatId, action: "reset", generation: "new", position: "42" });
	expect(request).toEqual({ start: "tail", checkpoints: [] });
	expect(f.journal.checkpoints(f.r.id, deadline()).checkpoints).toEqual([
		{ chatId, generation: "new", position: "42" },
	]);
});

test("forget-source preserves source and inbox when fences change during tail handshake", async () => {
	const f = setup();
	const rows = f.journal.inbox(f.r.id, deadline());
	const client: StreamClient = {
		subscribe() {
			throw new Error("Unexpected");
		},
		async handshake() {
			f.journal.enter(f.r.context_key, transition(f.journal, f.r, "preference", { preference: "auto" }), deadline());
			return {
				hello: { type: "hello", identityId, runtimeId },
				sources: [{ chatId, generation: "new", position: "42" }],
			};
		},
	};
	await expect(
		recoverSource(f.journal, { receiverId: f.r.id, chatId, resetToTail: true }, { ...f.options, client }),
	).rejects.toMatchObject({ code: "assignment_transitioning" });
	expect(f.journal.inbox(f.r.id, deadline())).toEqual(rows);
	expect(f.journal.checkpoints(f.r.id, deadline()).checkpoints).toEqual([{ chatId, generation, position: "1" }]);
	expect(f.journal.endpointLock(f.r.endpoint_key, deadline())).toBeNull();
});

test("forget-source re-checks orphan access inside the commit transaction", async () => {
	const f = setup("claude:old");
	const start = processIdentity(process.pid);
	if (!start) throw new Error("Missing process identity");
	const client: StreamClient = {
		subscribe() {
			throw new Error("Unexpected");
		},
		async handshake() {
			f.journal.registerBinding(
				{ pid: process.pid, processStart: start, hookStart: start, contextKey: f.r.context_key },
				Date.now(),
				deadline(),
			);
			return { hello: { type: "hello", identityId, runtimeId }, sources: [{ chatId, generation, position: "42" }] };
		},
	};
	await expect(
		recoverSource(
			f.journal,
			{ receiverId: f.r.id, chatId, resetToTail: true },
			{ ...f.options, contextKey: "claude:new", client },
		),
	).rejects.toMatchObject({ code: "receiver_context_mismatch" });
	expect(f.journal.inbox(f.r.id, deadline())).toHaveLength(1);
});

test("orphaned Claude source recovery reports orphaned from another Claude context", async () => {
	const f = setup("claude:old");
	expect(
		await recoverSource(
			f.journal,
			{ receiverId: f.r.id, chatId, resetToTail: false },
			{ ...f.options, contextKey: "claude:new" },
		),
	).toEqual({ chatId, action: "removed", orphaned: true });
});

test("resolve requires the named head and leaves a mismatched batch intact", () => {
	const f = setup();
	const head = f.journal.head(f.r.id, deadline());
	expect(() =>
		resolveBatch(f.journal, { receiverId: f.r.id, batchId: "other", action: "received" }, f.options),
	).toThrow(expect.objectContaining({ code: "batch_mismatch" }));
	expect(f.journal.head(f.r.id, deadline())).toEqual(head);
	expect(f.journal.endpointLock(f.r.endpoint_key, deadline())).toBeNull();
});

for (const action of ["received", "retry"] as const) {
	test(`resolve ${action} clears the named head's receipt_overdue and reports native output is retained`, () => {
		const f = fixture();
		const r = selected(f.journal);
		const a = attempt(f.journal, r);
		baseline(f.journal, r, a);
		enqueue(f.journal, r, a);
		const offered = f.journal.reserve({ receiverId: r.id, fences: a, via: "hook" }, Date.now(), deadline());
		if (!offered) throw new Error("Expected offer");
		f.journal.failure(
			r.id,
			a,
			{
				code: "receipt_overdue",
				message: "Overdue",
				subsystem: "push",
				endpointEpoch: r.endpoint_epoch,
				at: Date.now(),
			},
			false,
			deadline(),
		);
		f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		f.raw.run("UPDATE receiver SET enabled=0 WHERE id=?", [r.id]);
		expect(
			resolveBatch(f.journal, { receiverId: r.id, batchId: offered.batchId, action }, { contextKey: r.context_key }),
		).toEqual({ batchId: offered.batchId, action, message: "Already-accepted native output is not retracted." });
		expect(f.journal.receiver(r.id, deadline()).failure).toBeNull();
		if (action === "retry")
			expect(f.journal.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
		else expect(f.journal.head(r.id, deadline())).toBeNull();
	});
}

test("Journal finishReply rejects a wrong owner and releases only the current token", () => {
	const f = setup();
	f.raw.run("UPDATE receiver SET enabled=1 WHERE id=?", [f.r.id]);
	const r = f.journal.receiver(f.r.id, deadline());
	const a = attempt(f.journal, r);
	const offered = f.journal.reserve({ receiverId: r.id, fences: a, via: "hook" }, Date.now(), deadline());
	if (!offered) throw new Error("Expected offer");
	const selected = selector(r, offered.batchId);
	const reply = f.journal.acquireReply(selected, Date.now(), deadline());
	expect(() => f.journal.finishReply(selected, "wrong", reply.fences, deadline())).toThrow(
		expect.objectContaining({ code: "owner_stale" }),
	);
	expect(() => f.journal.ack(selected, Date.now(), deadline())).toThrow(
		expect.objectContaining({ code: "reply_in_progress" }),
	);
	f.journal.finishReply(selected, reply.owner, reply.fences, deadline());
	expect(f.journal.ack(selected, Date.now(), deadline()).advanced).toBe(true);
});
