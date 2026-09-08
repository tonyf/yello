import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryCursor, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { codexContext } from "@/lib/session-context";
import { SessionStore } from "@/lib/session-store";
import { MAX_BATCHES_PER_EVENT, RECEIPT_HISTORY } from "./constants";
import { DeliveryDatabase } from "./database";
import { DeliveryFailure } from "./errors";
import { processIdentity } from "./process-identity";
import { type Endpoint, endpointKey, type Receiver } from "./types";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const serverUrl = "https://example.test";
const T0 = 1_700_000_000_000;
const generation = "2026-01-01T00:00:00.000Z";

function fixture(options: { replay?: boolean; threadId?: string } = {}) {
	const root = mkdtempSync(join(tmpdir(), "yello-receiver-store-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const database = DeliveryDatabase.open(join(root, "receivers.sqlite"));
	cleanup.push(() => database.close());
	const sessions = new SessionStore(database);
	const store = sessions.receivers;
	const threadId = options.threadId ?? "thread-a";
	const context = codexContext(threadId);
	const endpoint: Endpoint = { harness: "codex", threadId, socketPath: join(root, "codex.sock") };
	const identityId = randomUUID();
	const runtimeId = randomUUID();
	const selection = { context, serverUrl, identityId, runtimeId, handle: "owner/a", endpoint, replay: options.replay };
	const { assignment, initialization } = sessions.select(selection);
	if (!assignment.receiverId || !initialization) throw new Error("Expected a receiver with an initialization lock");
	const id = assignment.receiverId;
	const chatId = randomUUID();
	return {
		database,
		sessions,
		store,
		id,
		identityId,
		runtimeId,
		assignment,
		selection,
		endpoint,
		chatId,
		owner: initialization.owner,
		release: () => initialization.release(),
		record: (event: DeliveryStreamEvent, now = T0) => store.recordStreamEvent(id, initialization.owner, event, now),
	};
}
type Fixture = ReturnType<typeof fixture>;

function reference(position: string, toAgentId: string) {
	return {
		position,
		messageId: `m-${position}`,
		fromAgentId: randomUUID(),
		toAgentId,
		createdAt: "2026-01-01T00:00:01Z",
	};
}
function batch(
	chatId: string,
	start: number,
	end: number,
	tail: number,
	positions: number[],
	toAgentId: string,
): DeliveryBatch {
	return {
		source: { chatId, generation },
		start: String(start),
		end: String(end),
		tail: String(tail),
		messages: positions.map((position) => reference(String(position), toAgentId)),
	};
}
/** Streams hello, the chat's source, and initialized; the receiver is then resuming from `position`. */
function handshake(f: Fixture, chatId = f.chatId, position = 0) {
	f.record({ type: "hello", identityId: f.identityId, runtimeId: f.runtimeId }, T0);
	f.record({ type: "source", source: { chatId, generation, position: String(position) } }, T0 + 1);
	f.record({ type: "initialized" }, T0 + 2);
}
/** Delivers one message at `position` and returns the new queued event's ID. */
function deliver(f: Fixture, position: number, now = T0 + 10, chatId = f.chatId) {
	f.record(
		{ type: "batch", batch: batch(chatId, position, position + 1, position + 1, [position], f.identityId) },
		now,
	);
	const row = f.database.handle
		.query<{ id: string }, [string]>("SELECT id FROM inbox WHERE receiver_id=? ORDER BY rowid DESC LIMIT 1")
		.get(f.id);
	if (!row) throw new Error("Expected a queued event");
	return row.id;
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
	expect(error).toBeInstanceOf(DeliveryFailure);
	return (error as DeliveryFailure).code;
}
async function exitedPid() {
	const child = Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" });
	await child.exited;
	return child.pid;
}
function foreignReceiver(f: Fixture, endpoint: Endpoint, overrides: Partial<Receiver> = {}): Receiver {
	return {
		id: randomUUID(),
		serverUrl,
		runtimeId: randomUUID(),
		identityId: randomUUID(),
		handle: "owner/other",
		endpoint,
		createdAt: T0,
		replay: false,
		assignment: { contextKey: f.selection.context.key, revision: randomUUID() },
		...overrides,
	};
}

// Receivers

test("receivers are created enabled, listed in creation order, and refuse a second enabled receiver per endpoint", () => {
	const f = fixture();
	const state = f.store.get(f.id);
	expect(state.enabled).toBe(true);
	expect(state.initialDone).toBe(false);
	expect(state.scanAt).toBe(0);
	expect(state.status).toEqual({ state: "starting" });
	expect(state.receiver.identityId).toBe(f.identityId);
	expect(state.receiver.assignment).toEqual({ contextKey: f.selection.context.key, revision: f.assignment.revision });

	expect(code(() => f.store.create(foreignReceiver(f, f.endpoint), true))).toBe("receiver_exists");
	const staged = foreignReceiver(f, f.endpoint);
	f.store.create(staged, false);
	expect(f.store.get(staged.id).enabled).toBe(false);
	expect(f.store.list().map((state) => state.receiver.id)).toEqual([f.id, staged.id]);

	const other = foreignReceiver(f, { harness: "claude", sessionId: "session-1" });
	f.store.create(other, true);
	expect(f.store.get(other.id).enabled).toBe(true);

	f.store.disable(f.id, { state: "paused" });
	expect(f.store.get(f.id).status).toEqual({ state: "paused" });
	const replacement = foreignReceiver(f, f.endpoint);
	f.store.create(replacement, true);
	expect(f.store.get(replacement.id).enabled).toBe(true);
	// Re-enabling the paused receiver would make two enabled receivers share the endpoint.
	expect(() => f.store.enable(f.id)).toThrow();
	expect(f.store.get(f.id).enabled).toBe(false);
});

test("get, update, status, enable and disable maintain receiver state", () => {
	const f = fixture();
	expect(code(() => f.store.get(randomUUID()))).toBe("receiver_not_found");
	expect(code(() => f.store.enable(randomUUID()))).toBe("receiver_not_found");
	f.store.status(f.id, { state: "connecting", message: "dialing" });
	expect(f.store.get(f.id).status).toEqual({ state: "connecting", message: "dialing" });
	f.store.disable(f.id);
	expect(f.store.get(f.id)).toMatchObject({ enabled: false, status: { state: "disabled" } });
	f.store.enable(f.id);
	expect(f.store.get(f.id)).toMatchObject({ enabled: true, status: { state: "starting" } });
	const moved: Endpoint = { harness: "codex", threadId: "thread-a", socketPath: "/tmp/other.sock" };
	f.store.update({ ...f.store.get(f.id).receiver, endpoint: moved, handle: "owner/renamed" });
	expect(f.store.get(f.id).receiver).toMatchObject({ endpoint: moved, handle: "owner/renamed" });
	expect(code(() => f.store.create(foreignReceiver(f, moved), true))).toBe("receiver_exists");
	f.store.create(foreignReceiver(f, f.endpoint), true);
});

// Stream checkpoints

test("the handshake records scan time, checkpoints and discovery, and the subscription resumes afterwards", () => {
	const f = fixture();
	expect(f.store.subscriptionRequest(f.id)).toEqual({ start: "tail", checkpoints: [] });
	expect(f.record({ type: "hello", identityId: f.identityId, runtimeId: f.runtimeId }, T0)).toBe(true);
	expect(f.store.get(f.id).scanAt).toBe(T0);
	expect(f.store.subscriptionRequest(f.id).start).toBe("resume");
	f.record({ type: "source", source: { chatId: f.chatId, generation, position: "5" } }, T0 + 1);
	expect(f.store.checkpoints(f.id)).toEqual([{ chatId: f.chatId, generation, position: "5" }]);
	expect(f.store.get(f.id).initialDone).toBe(false);
	f.record({ type: "heartbeat" }, T0 + 2);
	expect(f.store.get(f.id).scanAt).toBe(T0 + 2);
	f.record({ type: "initialized" }, T0 + 3);
	expect(f.store.get(f.id).initialDone).toBe(true);
	expect(f.store.subscriptionRequest(f.id)).toEqual({
		start: "resume",
		checkpoints: [{ chatId: f.chatId, generation, position: "5" }],
	});
	// Every event stamps the scan time, including a repeated handshake.
	f.record({ type: "hello", identityId: f.identityId, runtimeId: f.runtimeId }, T0 + 9);
	expect(f.store.get(f.id).scanAt).toBe(T0 + 9);
});

test("a replay receiver starts with replay until it has scanned", () => {
	const f = fixture({ replay: true });
	expect(f.store.subscriptionRequest(f.id).start).toBe("replay");
	f.record({ type: "hello", identityId: f.identityId, runtimeId: f.runtimeId });
	expect(f.store.subscriptionRequest(f.id).start).toBe("resume");
});

test("sources register once and a recreated chat stream stops the receiver", () => {
	const f = fixture();
	handshake(f, f.chatId, 3);
	f.record({ type: "source", source: { chatId: f.chatId, generation, position: "9" } });
	expect(f.store.checkpoints(f.id)).toEqual([{ chatId: f.chatId, generation, position: "3" }]);
	const other = randomUUID();
	f.record({ type: "source", source: { chatId: other, generation, position: "0" } });
	expect(
		f.store
			.checkpoints(f.id)
			.map((cursor) => cursor.chatId)
			.sort(),
	).toEqual([f.chatId, other].sort());
	const error = failure(() =>
		f.record({ type: "source", source: { chatId: f.chatId, generation: "2026-02-01T00:00:00.000Z", position: "3" } }),
	) as DeliveryFailure;
	expect(error.code).toBe("source_changed");
	expect(error.disposition).toBe("stop");
});

test("checkpoints advance on empty and message batches; only message batches are queued", () => {
	const f = fixture();
	handshake(f);
	f.record({ type: "batch", batch: batch(f.chatId, 0, 2, 5, [], f.identityId) }, T0 + 10);
	expect(f.store.checkpoints(f.id)[0]?.position).toBe("2");
	expect(f.store.depth(f.id)).toBe(0);
	expect(f.store.head(f.id)).toBeNull();
	expect(f.store.get(f.id).scanAt).toBe(T0 + 10);

	const delivered = batch(f.chatId, 2, 4, 5, [2, 3], f.identityId);
	f.record({ type: "batch", batch: delivered }, T0 + 11);
	expect(f.store.checkpoints(f.id)[0]?.position).toBe("4");
	expect(f.store.depth(f.id)).toBe(1);
	const head = f.store.head(f.id);
	expect(head).toMatchObject({
		kind: "messages",
		phase: "queued",
		offers: 0,
		receiverId: f.id,
		identityId: f.identityId,
		createdAt: T0 + 11,
		assignmentRevision: f.assignment.revision,
		batch: delivered,
	});
	// The next batch must continue from the new checkpoint.
	expect(code(() => f.record({ type: "batch", batch: batch(f.chatId, 2, 5, 5, [4], f.identityId) }))).toBe(
		"delivery_protocol_error",
	);
	f.record({ type: "batch", batch: batch(f.chatId, 4, 5, 5, [4], f.identityId) });
	expect(f.store.depth(f.id)).toBe(2);
	expect(f.store.head(f.id)?.id).toBe(head?.id);
});

test("invalid batches stop the receiver and leave the checkpoint and scan time untouched", () => {
	const f = fixture();
	handshake(f, f.chatId, 2);
	const scanned = f.store.get(f.id).scanAt;
	const invalid: [string, DeliveryBatch, RegExp][] = [
		["wrong start", batch(f.chatId, 3, 4, 4, [3], f.identityId), /checkpoint/],
		[
			"wrong generation",
			{
				...batch(f.chatId, 2, 3, 3, [2], f.identityId),
				source: { chatId: f.chatId, generation: "2027-01-01T00:00:00.000Z" },
			},
			/checkpoint/,
		],
		["unknown chat", batch(randomUUID(), 2, 3, 3, [2], f.identityId), /checkpoint/],
		["end before start", batch(f.chatId, 2, 1, 4, [], f.identityId), /range/],
		["end beyond tail", batch(f.chatId, 2, 5, 4, [], f.identityId), /range/],
		["message before start", batch(f.chatId, 2, 4, 4, [1], f.identityId), /outside/],
		["message at end", batch(f.chatId, 2, 4, 4, [4], f.identityId), /outside/],
		["messages out of order", batch(f.chatId, 2, 5, 5, [3, 2], f.identityId), /outside/],
		["duplicate positions", batch(f.chatId, 2, 5, 5, [3, 3], f.identityId), /outside/],
		["wrong recipient", batch(f.chatId, 2, 4, 4, [2], randomUUID()), /outside/],
	];
	for (const [name, value, message] of invalid) {
		const error = failure(() => f.record({ type: "batch", batch: value }, T0 + 50)) as DeliveryFailure;
		expect([name, error.code]).toEqual([name, "delivery_protocol_error"]);
		expect(error.message).toMatch(message);
	}
	expect(() =>
		f.record({ type: "batch", batch: { ...batch(f.chatId, 2, 3, 3, [], f.identityId), start: "02" } }),
	).toThrow();
	expect(f.store.checkpoints(f.id)[0]?.position).toBe("2");
	expect(f.store.depth(f.id)).toBe(0);
	expect(f.store.get(f.id).scanAt).toBe(scanned);
});

test("enqueue accepts several batches in one event but never more than the protocol limit", () => {
	const f = fixture();
	handshake(f);
	const batches = Array.from({ length: MAX_BATCHES_PER_EVENT + 1 }, (_, index) =>
		batch(f.chatId, index, index + 1, 20, [index], f.identityId),
	);
	expect(code(() => f.store.enqueue(f.id, batches, T0))).toBe("delivery_protocol_error");
	expect(f.store.depth(f.id)).toBe(0);
	f.store.enqueue(f.id, batches.slice(0, MAX_BATCHES_PER_EVENT), T0);
	expect(f.store.depth(f.id)).toBe(MAX_BATCHES_PER_EVENT);
	expect(f.store.checkpoints(f.id)[0]?.position).toBe(String(MAX_BATCHES_PER_EVENT));
	// A batch that fails midway rolls back the whole event.
	expect(code(() => f.store.enqueue(f.id, [batches[MAX_BATCHES_PER_EVENT], batches[0]], T0))).toBe(
		"delivery_protocol_error",
	);
	expect(f.store.checkpoints(f.id)[0]?.position).toBe(String(MAX_BATCHES_PER_EVENT));
	expect(f.store.depth(f.id)).toBe(MAX_BATCHES_PER_EVENT);
});

test("stream progress needs the worker lock and stops once the receiver is disabled", () => {
	const f = fixture();
	const hello: DeliveryStreamEvent = { type: "hello", identityId: f.identityId, runtimeId: f.runtimeId };
	expect(code(() => f.store.recordStreamEvent(f.id, randomUUID(), hello, T0))).toBe("receiver_locked");
	expect(f.store.get(f.id).scanAt).toBe(0);
	expect(code(() => f.store.recordStreamEvent(f.id, f.owner, hello, T0, randomUUID()))).toBe("assignment_changed");
	expect(f.record(hello, T0)).toBe(true);
	expect(f.store.recordStreamEvent(f.id, f.owner, { type: "heartbeat" }, T0 + 1, f.assignment.revision)).toBe(true);
	f.store.disable(f.id, { state: "paused" });
	expect(f.record({ type: "heartbeat" }, T0 + 2)).toBe(false);
	expect(f.store.get(f.id).scanAt).toBe(T0 + 1);
	f.release();
	expect(code(() => f.record(hello, T0 + 3))).toBe("receiver_locked");
});

// Native queue

test("the head is the outstanding offer, else the probe, else the oldest batch", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	const second = deliver(f, 1);
	expect(f.store.head(f.id)?.id).toBe(first);
	f.store.connected(f.id, "gen-1", T0 + 20);
	f.store.ensureProbe(f.id, T0 + 21);
	expect(f.store.depth(f.id)).toBe(3);
	const probe = f.store.head(f.id);
	expect(probe).toMatchObject({ kind: "probe", phase: "queued", connectionGeneration: "gen-1", createdAt: T0 + 21 });
	if (!probe || probe.kind !== "probe") throw new Error("Expected a probe head");
	expect(f.store.offered(f.id, probe.id, { via: "codex", at: T0 + 22 })).toBe(true);
	const third = deliver(f, 2, T0 + 23);
	expect(f.store.head(f.id)).toMatchObject({ id: probe.id, phase: "offered" });
	expect(f.store.acknowledge(f.id, probe.id, T0 + 24)).toBe(true);
	expect(f.store.head(f.id)?.id).toBe(first);
	expect(f.store.offered(f.id, first, { via: "hook", at: T0 + 25 })).toBe(true);
	deliver(f, 3, T0 + 26);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "offered" });
	f.store.acknowledge(f.id, first, T0 + 27);
	expect(f.store.head(f.id)?.id).toBe(second);
	f.store.offered(f.id, second, { via: "hook", at: T0 + 28 });
	f.store.acknowledge(f.id, second, T0 + 29);
	expect(f.store.head(f.id)?.id).toBe(third);
	expect(f.store.depth(f.id)).toBe(2);
});

test("a probe exists only for an active unverified connection without an outstanding offer", () => {
	const f = fixture();
	handshake(f);
	f.store.ensureProbe(f.id, T0);
	expect(f.store.depth(f.id)).toBe(0);
	f.store.connected(f.id, "gen-1", T0 + 1);
	expect(f.store.connection(f.id)).toEqual({ generation: "gen-1", connectedAt: T0 + 1, active: true });
	f.store.disconnect(f.id);
	f.store.ensureProbe(f.id, T0 + 2);
	expect(f.store.depth(f.id)).toBe(0);
	f.store.connected(f.id, "gen-1", T0 + 3);
	f.store.ensureProbe(f.id, T0 + 4);
	f.store.ensureProbe(f.id, T0 + 5);
	expect(f.store.depth(f.id)).toBe(1);
	const probe = f.store.head(f.id);
	if (probe?.kind !== "probe") throw new Error("Expected a probe");
	expect(probe).toMatchObject({
		receiverId: f.id,
		identityId: f.identityId,
		assignmentRevision: f.assignment.revision,
		connectionGeneration: "gen-1",
		offers: 0,
	});
	f.store.offered(f.id, probe.id, { via: "codex", at: T0 + 6 });
	f.store.acknowledge(f.id, probe.id, T0 + 7);
	expect(f.store.connection(f.id)).toEqual({
		generation: "gen-1",
		connectedAt: T0 + 3,
		active: true,
		verifiedAt: T0 + 7,
	});
	f.store.ensureProbe(f.id, T0 + 8);
	expect(f.store.depth(f.id)).toBe(0);

	const first = deliver(f, 0, T0 + 9);
	f.store.disconnect(f.id);
	f.store.connected(f.id, "gen-2", T0 + 10);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 11 });
	f.store.ensureProbe(f.id, T0 + 12);
	expect(f.store.depth(f.id)).toBe(1);
	f.store.acknowledge(f.id, first, T0 + 13);
	f.store.ensureProbe(f.id, T0 + 14);
	expect(f.store.head(f.id)).toMatchObject({ kind: "probe", connectionGeneration: "gen-2" });
});

test("offers record the presentation and are refused off-head, disabled, unassigned or without the lock", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	const second = deliver(f, 1);
	expect(f.store.offered(f.id, second, { via: "hook", at: T0 + 20 })).toBe(false);
	expect(f.store.offered(f.id, randomUUID(), { via: "hook", at: T0 + 20 })).toBe(false);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "queued", offers: 0 });
	expect(code(() => f.store.offered(f.id, first, { via: "hook", at: T0 + 20 }, randomUUID()))).toBe("receiver_locked");
	const offer = { via: "codex" as const, at: T0 + 21, turnId: "turn-1", uncertain: true };
	expect(f.store.offered(f.id, first, offer, f.owner)).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "offered", offers: 1, offer, offeredAt: T0 + 21 });
	expect(f.store.offered(f.id, first, { via: "hook", at: T0 + 22 })).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ phase: "offered", offers: 2, offer: { via: "hook", at: T0 + 22 } });

	f.store.disable(f.id, { state: "paused" });
	expect(code(() => f.store.offered(f.id, first, { via: "hook", at: T0 + 23 }))).toBe("receiver_disabled");
	expect(f.store.head(f.id)).toMatchObject({ offers: 2 });
	f.store.enable(f.id);
	f.release();
	f.store.requeue(f.id, first);
	f.sessions.select({ ...f.selection, identityId: randomUUID(), runtimeId: randomUUID(), preference: "manual" });
	expect(code(() => f.store.offered(f.id, first, { via: "hook", at: T0 + 24 }))).toBe("assignment_changed");
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "queued", offers: 2 });
});

test("requeue makes an offer eligible again, optionally forgetting how often it was offered", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	expect(f.store.requeue(f.id, randomUUID())).toBe(false);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 1 });
	f.store.offered(f.id, first, { via: "hook", at: T0 + 2 });
	expect(f.store.requeue(f.id, first)).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "queued", offers: 2 });
	expect(f.store.head(f.id)).not.toHaveProperty("offer");
	f.store.offered(f.id, first, { via: "hook", at: T0 + 3 });
	expect(f.store.head(f.id)).toMatchObject({ offers: 3 });
	expect(f.store.requeue(f.id, first, true)).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "queued", offers: 0 });
	// A queued event is not acknowledgeable until it is offered again.
	expect(code(() => f.store.acknowledge(f.id, first, T0 + 4))).toBe("receiver_batch_mismatch");
});

test("receipts advance the queue once and repeat idempotently", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	const second = deliver(f, 1);
	expect(code(() => f.store.acknowledge(f.id, first, T0 + 1))).toBe("receiver_batch_mismatch");
	expect(code(() => f.store.acknowledge(f.id, second, T0 + 1))).toBe("receiver_batch_mismatch");
	expect(code(() => f.store.acknowledge(f.id, randomUUID(), T0 + 1))).toBe("receiver_batch_mismatch");
	f.store.offered(f.id, first, { via: "hook", at: T0 + 2 });
	expect(code(() => f.store.acknowledge(f.id, second, T0 + 3))).toBe("receiver_batch_mismatch");
	expect(f.store.acknowledge(f.id, first, T0 + 3)).toBe(true);
	expect(f.store.head(f.id)).toMatchObject({ id: second, phase: "queued" });
	expect(f.store.depth(f.id)).toBe(1);
	expect(f.store.acknowledge(f.id, first, T0 + 4)).toBe(false);
	expect(f.store.head(f.id)?.id).toBe(second);
	// A receipt survives the receiver being disabled and reassigned.
	f.store.disable(f.id, { state: "paused" });
	expect(f.store.acknowledge(f.id, first, T0 + 5)).toBe(false);
});

test("a receipt is fenced by the event's assignment revision", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 1 });
	f.release();
	// Runtime rotation keeps the receiver but changes the revision; queued rows are restamped once no offer is out.
	const blocked = failure(() => f.sessions.select({ ...f.selection, runtimeId: randomUUID() })) as { code: string };
	expect(blocked.code).toBe("identity_switch_pending");
	f.store.requeue(f.id, first);
	const rotated = f.sessions.select({ ...f.selection, runtimeId: randomUUID() });
	expect(rotated.assignment.revision).not.toBe(f.assignment.revision);
	expect(f.store.head(f.id)?.assignmentRevision).toBe(rotated.assignment.revision);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 2 });
	expect(f.store.acknowledge(f.id, first, T0 + 3)).toBe(true);
});

test("a probe receipt verifies its connection and is rejected once the connection is gone", () => {
	const f = fixture();
	handshake(f);
	f.store.connected(f.id, "gen-1", T0);
	f.store.ensureProbe(f.id, T0 + 1);
	const probe = f.store.head(f.id);
	if (probe?.kind !== "probe") throw new Error("Expected a probe");
	f.store.offered(f.id, probe.id, { via: "claude", at: T0 + 2 });
	f.store.disconnect(f.id);
	expect(f.store.connection(f.id)).toEqual({ generation: "gen-1", connectedAt: T0, active: false });
	expect(f.store.head(f.id)?.id).toBe(probe.id);
	const error = failure(() => f.store.acknowledge(f.id, probe.id, T0 + 3)) as DeliveryFailure;
	expect(error.code).toBe("connection_changed");
	expect(f.store.head(f.id)).toMatchObject({ id: probe.id, phase: "offered" });
	// Reconnecting under a new generation replaces the old probe.
	f.store.connected(f.id, "gen-2", T0 + 4);
	expect(f.store.depth(f.id)).toBe(0);
	expect(code(() => f.store.acknowledge(f.id, probe.id, T0 + 5))).toBe("receiver_batch_mismatch");
	f.store.ensureProbe(f.id, T0 + 6);
	const replacement = f.store.head(f.id);
	if (replacement?.kind !== "probe") throw new Error("Expected a replacement probe");
	expect(replacement.id).not.toBe(probe.id);
	expect(replacement.connectionGeneration).toBe("gen-2");
	f.store.offered(f.id, replacement.id, { via: "claude", at: T0 + 7 });
	f.store.acknowledge(f.id, replacement.id, T0 + 8);
	expect(f.store.connection(f.id)).toEqual({
		generation: "gen-2",
		connectedAt: T0 + 4,
		active: true,
		verifiedAt: T0 + 8,
	});
	// Reconnecting with the same generation keeps the verified state.
	f.store.connected(f.id, "gen-2", T0 + 9);
	expect(f.store.connection(f.id)?.verifiedAt).toBe(T0 + 8);
	f.store.disconnect(f.id);
	expect(f.store.connection(f.id)).toEqual({ generation: "gen-2", connectedAt: T0 + 4, active: false });
	f.store.disconnect(f.id);
	expect(f.store.connection(f.id)?.active).toBe(false);
});

test("connections belong to assigned receivers and are dropped when the receiver is disabled", () => {
	const f = fixture();
	handshake(f);
	f.store.connected(f.id, "gen-1", T0);
	f.store.disable(f.id, { state: "paused" });
	expect(f.store.connection(f.id)?.active).toBe(false);
	f.release();
	f.sessions.select({ ...f.selection, identityId: randomUUID(), runtimeId: randomUUID(), preference: "manual" });
	expect(code(() => f.store.connected(f.id, "gen-2", T0 + 1))).toBe("assignment_changed");
	expect(code(() => f.store.ensureProbe(f.id, T0 + 2))).toBe("assignment_changed");
});

test("receipt history keeps the most recent acknowledgements only", () => {
	const f = fixture();
	handshake(f);
	const ids: string[] = [];
	f.store.transaction(() => {
		for (let position = 0; position <= RECEIPT_HISTORY; position++) {
			const id = deliver(f, position, T0 + position);
			f.store.offered(f.id, id, { via: "hook", at: T0 + position });
			expect(f.store.acknowledge(f.id, id, T0 + position)).toBe(true);
			ids.push(id);
		}
	});
	expect(f.store.depth(f.id)).toBe(0);
	expect(f.store.checkpoints(f.id)[0]?.position).toBe(String(RECEIPT_HISTORY + 1));
	// The oldest receipt was trimmed, so its repeat is no longer recognized.
	expect(code(() => f.store.acknowledge(f.id, ids[0], T0))).toBe("receiver_batch_mismatch");
	expect(f.store.acknowledge(f.id, ids[1], T0)).toBe(false);
	expect(f.store.acknowledge(f.id, ids[RECEIPT_HISTORY], T0)).toBe(false);
});

test("resolution needs a paused receiver and treats the head as received or presents it again", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	const second = deliver(f, 1);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 1 });
	f.store.offered(f.id, first, { via: "hook", at: T0 + 2 });
	expect(code(() => f.store.resolve(f.id, first, "received", T0 + 3))).toBe("receiver_locked");
	f.release();
	expect(code(() => f.store.resolve(f.id, first, "received", T0 + 3))).toBe("receiver_enabled");
	f.store.disable(f.id, { state: "paused" });
	expect(code(() => f.store.resolve(f.id, second, "received", T0 + 3))).toBe("receiver_batch_mismatch");
	f.store.resolve(f.id, first, "retry", T0 + 4);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "queued", offers: 0 });
	f.store.resolve(f.id, first, "received", T0 + 5);
	expect(f.store.head(f.id)?.id).toBe(second);
	expect(f.store.acknowledge(f.id, first, T0 + 6)).toBe(false);
	// Resolution leaves no lock behind.
	expect(f.store.worker(f.id)).toBeNull();
	f.store.enable(f.id);
	f.store.acquire(f.id);
	expect(code(() => f.store.resolve(f.id, second, "received", T0 + 7))).toBe("receiver_locked");
});

test("resolving a probe as received drops it without a receipt", () => {
	const f = fixture();
	handshake(f);
	f.store.connected(f.id, "gen-1", T0);
	f.store.ensureProbe(f.id, T0 + 1);
	const probe = f.store.head(f.id);
	if (probe?.kind !== "probe") throw new Error("Expected a probe");
	f.release();
	f.store.disable(f.id, { state: "paused" });
	f.store.resolve(f.id, probe.id, "received", T0 + 2);
	expect(f.store.depth(f.id)).toBe(0);
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	expect(code(() => f.store.acknowledge(f.id, probe.id, T0 + 3))).toBe("receiver_batch_mismatch");
});

test("forgetting a source retires one chat's checkpoint and unoffered batches only", () => {
	const f = fixture();
	const other = randomUUID();
	handshake(f);
	f.record({ type: "source", source: { chatId: other, generation, position: "0" } });
	const first = deliver(f, 0);
	deliver(f, 1);
	const foreign = deliver(f, 0, T0 + 12, other);
	expect(f.store.depth(f.id)).toBe(3);
	const cursor: DeliveryCursor = { chatId: f.chatId, generation, position: "2" };
	const revision = f.assignment.revision;
	expect(code(() => f.store.forgetSource(f.id, cursor, revision))).toBe("receiver_locked");
	f.release();
	expect(code(() => f.store.forgetSource(f.id, cursor, revision))).toBe("receiver_enabled");
	f.store.disable(f.id, { state: "paused" });
	expect(code(() => f.store.forgetSource(f.id, cursor, randomUUID()))).toBe("assignment_changed");
	expect(code(() => f.store.forgetSource(f.id, { ...cursor, position: "1" }, revision))).toBe("source_changed");
	expect(code(() => f.store.forgetSource(f.id, { ...cursor, generation: "2027-01-01T00:00:00.000Z" }, revision))).toBe(
		"source_changed",
	);
	expect(code(() => f.store.forgetSource(f.id, { ...cursor, chatId: randomUUID() }, revision))).toBe("source_changed");
	expect(
		code(() => f.store.forgetSource(f.id, cursor, revision, { chatId: randomUUID(), generation, position: "0" })),
	).toBe("source_changed");
	expect(f.store.depth(f.id)).toBe(3);
	expect(f.store.checkpoints(f.id)).toHaveLength(2);

	f.store.enable(f.id);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 20 });
	f.store.disable(f.id, { state: "paused" });
	expect(code(() => f.store.forgetSource(f.id, cursor, revision))).toBe("receiver_batch_pending");
	f.store.resolve(f.id, first, "received", T0 + 21);

	expect(f.store.forgetSource(f.id, cursor, revision)).toEqual({ removedBatches: 1 });
	expect(f.store.checkpoints(f.id)).toEqual([{ chatId: other, generation, position: "1" }]);
	expect(f.store.depth(f.id)).toBe(1);
	expect(f.store.head(f.id)?.id).toBe(foreign);
	expect(f.store.worker(f.id)).toBeNull();

	const replacement: DeliveryCursor = { chatId: other, generation: "2026-03-01T00:00:00.000Z", position: "7" };
	expect(f.store.forgetSource(f.id, { chatId: other, generation, position: "1" }, revision, replacement)).toEqual({
		removedBatches: 1,
		checkpoint: replacement,
	});
	expect(f.store.checkpoints(f.id)).toEqual([replacement]);
	expect(f.store.depth(f.id)).toBe(0);
});

// Worker and reply locks

test("the worker lock is exclusive per endpoint while its process lives and can be reclaimed after it exits", async () => {
	const f = fixture();
	expect(f.store.worker(f.id)).toEqual({ pid: process.pid, role: "setup", running: true });
	expect(f.store.ownsWorker(f.id, f.owner)).toBe(true);
	expect(f.store.ownsWorker(f.id, randomUUID())).toBe(false);
	expect(f.store.assertWorker(f.id, f.owner)).toBe(true);
	expect(code(() => f.store.assertWorker(f.id, randomUUID()))).toBe("receiver_locked");
	expect(code(() => f.store.acquire(f.id))).toBe("receiver_locked");
	expect(f.store.stopWorker(f.id)).toBe(false);
	f.store.disable(f.id, { state: "paused" });
	expect(f.store.assertWorker(f.id, f.owner)).toBe(false);
	f.store.enable(f.id);
	f.release();
	f.release();
	expect(f.store.worker(f.id)).toBeNull();
	expect(f.store.ownsWorker(f.id, f.owner)).toBe(false);
	expect(code(() => f.store.assertWorker(f.id, f.owner))).toBe("receiver_locked");

	const key = endpointKey(f.endpoint);
	const dead = await exitedPid();
	f.database.handle
		.query("INSERT INTO worker_lock VALUES (?,?,?,?,'worker',?)")
		.run(key, "stale-owner", dead, "darwin:0:0", f.id);
	expect(f.store.worker(f.id)).toEqual({ pid: dead, role: "worker", running: false });
	expect(f.store.stopWorker(f.id)).toBe(false);
	const lock = f.store.acquire(f.id);
	expect(f.store.worker(f.id)).toEqual({ pid: process.pid, role: "worker", running: true });
	expect(f.store.ownsWorker(f.id, lock.owner)).toBe(true);
	expect(f.store.ownsWorker(f.id, "stale-owner")).toBe(false);
	lock.release();

	// A second receiver on the same endpoint sees the lock, but the lock names one receiver.
	const staged = foreignReceiver(f, f.endpoint);
	f.store.create(staged, false);
	const mine = f.store.acquire(f.id);
	expect(f.store.worker(staged.id)).toBeNull();
	expect(code(() => f.store.acquire(staged.id))).toBe("receiver_locked");
	mine.release();
	f.store.acquire(staged.id).release();
});

test("stopWorker signals a live foreign worker and reports whether it did", async () => {
	const f = fixture();
	f.release();
	const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
		stdout: "ignore",
		stderr: "ignore",
	});
	cleanup.push(() => child.kill());
	try {
		f.database.handle
			.query("INSERT INTO worker_lock VALUES (?,?,?,?,'worker',?)")
			.run(endpointKey(f.endpoint), "foreign", child.pid, processIdentity(child.pid), f.id);
		expect(f.store.worker(f.id)).toEqual({ pid: child.pid, role: "worker", running: true });
		expect(code(() => f.store.acquire(f.id))).toBe("receiver_locked");
		expect(f.store.ownsWorker(f.id, "foreign")).toBe(false);
		expect(f.store.stopWorker(f.id)).toBe(true);
		await child.exited;
		expect(child.signalCode).toBe("SIGTERM");
	} finally {
		child.kill();
		await child.exited;
	}
	expect(f.store.worker(f.id)).toEqual({ pid: child.pid, role: "worker", running: false });
	expect(f.store.stopWorker(f.id)).toBe(false);
	f.store.acquire(f.id).release();
	expect(f.store.worker(f.id)).toBeNull();
});

test("a reply in progress blocks receipt and resolution until it is released", () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 1 });
	const reply = f.store.acquireReply(f.id);
	const error = failure(() => f.store.acknowledge(f.id, first, T0 + 2)) as DeliveryFailure;
	expect(error.code).toBe("reply_in_progress");
	expect(error.disposition).toBe("retry");
	expect(code(() => f.store.acquireReply(f.id))).toBe("reply_in_progress");
	expect(code(() => f.store.assertNoReply(f.id))).toBe("reply_in_progress");
	f.release();
	f.store.disable(f.id, { state: "paused" });
	expect(code(() => f.store.resolve(f.id, first, "received", T0 + 3))).toBe("reply_in_progress");
	f.store.enable(f.id);
	expect(f.store.head(f.id)).toMatchObject({ id: first, phase: "offered" });
	reply.release();
	reply.release();
	f.store.assertNoReply(f.id);
	expect(f.store.acknowledge(f.id, first, T0 + 4)).toBe(true);
	f.store.acquireReply(f.id).release();
});

test("a reply lock left by an exited process is cleared", async () => {
	const f = fixture();
	handshake(f);
	const first = deliver(f, 0);
	f.store.offered(f.id, first, { via: "hook", at: T0 + 1 });
	const dead = await exitedPid();
	f.database.handle.query("INSERT INTO reply_lock VALUES (?,?,?,?)").run(f.id, "crashed", dead, "darwin:0:0");
	expect(f.store.acknowledge(f.id, first, T0 + 2)).toBe(true);
	expect(f.database.handle.query("SELECT 1 FROM reply_lock WHERE receiver_id=?").get(f.id)).toBeNull();
	f.database.handle.query("INSERT INTO reply_lock VALUES (?,?,?,?)").run(f.id, "crashed", dead, "darwin:0:0");
	const reply = f.store.acquireReply(f.id);
	expect(code(() => f.store.acquireReply(f.id))).toBe("reply_in_progress");
	reply.release();
});
