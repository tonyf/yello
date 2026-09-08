import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ReceiverStore } from "./delivery/store";
import { claudeContext, codexContext } from "./session-context";
import { SessionStore } from "./session-store";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});
function fixture() {
	const root = mkdtempSync("/tmp/yello-assignment-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const store = new SessionStore(new ReceiverStore(join(root, "receivers.sqlite")));
	cleanup.push(() => store.close());
	const selection = {
		context: codexContext("thread"),
		serverUrl: "https://example.test",
		identityId: "a",
		runtimeId: "runtime-a",
		handle: "owner/a",
		endpoint: { harness: "codex" as const, threadId: "thread", socketPath: "/tmp/socket" },
	};
	return { root, store, selection };
}

test("repeated identity selection preserves its revision and receiver; pausing survives setup", () => {
	const { store, selection } = fixture();
	const first = store.select(selection);
	if (!first.receiverId) throw new Error("Expected a receiver");
	const second = store.select(selection);
	expect(second.revision).toBe(first.revision);
	expect(second.receiverId).toBe(first.receiverId);
	store.setPreference(selection.context.key, selection.serverUrl, "paused");
	const paused = store.select(selection);
	expect(paused.preference).toBe("paused");
	expect(store.receivers.get(first.receiverId).enabled).toBe(false);
	expect(store.select({ ...selection, preference: "auto" }).revision).toBe(first.revision);
});

test("switching identities fences the old worker before committing and reuses checkpoints on return", () => {
	const { store, selection } = fixture();
	const first = store.select(selection);
	if (!first.receiverId) throw new Error("Expected a receiver");
	const id = first.receiverId;
	store.receivers.db.query("INSERT INTO source VALUES (?,?,?,?,?)").run(id, "chat", "generation", "42", 0);
	const worker = store.receivers.acquire(id);
	const target = { ...selection, identityId: "b", runtimeId: "runtime-b", handle: "owner/b" };
	expect(store.select(target).state).toBe("switching");
	expect(store.get(selection.context.key, selection.serverUrl)?.identityId).toBe("a");
	expect(store.receivers.assertWorker(id, worker.owner)).toBe(false);
	worker.release();
	const next = store.select(target);
	expect(next.identityId).toBe("b");
	expect(() => store.receivers.assertAssigned(id, first.revision)).toThrow("earlier session assignment");
	const back = store.select(selection);
	expect(back.receiverId).toBe(id);
	expect(back.revision).not.toBe(first.revision);
	expect(store.receivers.checkpoints(id)[0].position).toBe("42");
	expect(() => store.receivers.assertAssigned(id, first.revision)).toThrow("earlier session assignment");
});

test("an uncertain submitted batch blocks identity switching without changing the active assignment", () => {
	const { store, selection } = fixture();
	const first = store.select(selection);
	if (!first.receiverId) throw new Error("Expected a receiver");
	store.receivers.db
		.query("INSERT INTO inbox(id,receiver_id,envelope,phase,receipt) VALUES (?,?,?,?,?)")
		.run(
			"pending",
			first.receiverId,
			JSON.stringify({ id: "pending", receiverId: first.receiverId }),
			"submitting",
			null,
		);
	expect(() => store.select({ ...selection, identityId: "b", runtimeId: "runtime-b", handle: "owner/b" })).toThrow(
		"current identity remains selected",
	);
	expect(store.get(selection.context.key, selection.serverUrl)).toEqual(first);
	expect(store.receivers.get(first.receiverId).enabled).toBe(true);
});

test("different contexts and servers keep independent assignments; manual children cannot claim the root receiver", () => {
	const { store, selection } = fixture();
	const root = {
		...selection,
		context: claudeContext("session"),
		endpoint: { harness: "claude" as const, sessionId: "session" },
	};
	const first = store.select(root);
	const child = store.select({
		...selection,
		context: claudeContext("session", "child"),
		endpoint: undefined,
		preference: "manual",
	});
	expect(child.receiverId).toBeNull();
	expect(store.get(root.context.key, root.serverUrl)?.receiverId).toBe(first.receiverId);
	const otherServer = store.select({
		...selection,
		serverUrl: "https://other.test",
		endpoint: undefined,
		preference: "manual",
	});
	expect(otherServer.serverUrl).toBe("https://other.test");
});

test("import preserves disabled legacy queues and does not enable contexts without receivers", () => {
	const { store, selection } = fixture();
	store.receivers.create({
		id: "legacy",
		serverUrl: selection.serverUrl,
		identityId: selection.identityId,
		runtimeId: selection.runtimeId,
		handle: selection.handle,
		endpoint: selection.endpoint,
		replay: false,
		createdAt: 0,
	});
	store.receivers.disable("legacy");
	store.receivers.db.query("INSERT INTO source VALUES (?,?,?,?,?)").run("legacy", "chat", "generation", "42", 0);
	const imported = store.importLegacy(selection);
	expect(imported.preference).toBe("paused");
	expect(imported.receiverId).toBe("legacy");
	expect(store.importLegacy(selection)).toEqual(imported);
	const manual = store.importLegacy({ ...selection, context: codexContext("another") });
	expect(manual.preference).toBe("manual");
	expect(manual.receiverId).toBeNull();
	expect(store.receivers.checkpoints("legacy")[0].position).toBe("42");
});

test("selection reserves initialization before another process can attach or initialize", () => {
	const { root, store, selection } = fixture();
	const peer = new SessionStore(new ReceiverStore(join(root, "receivers.sqlite")));
	cleanup.push(() => peer.close());
	const setup = store.selectForSetup(selection);
	const id = setup.assignment.receiverId;
	if (!id || !setup.initialization) throw new Error("Expected initialization ownership");
	cleanup.push(setup.initialization.release);
	expect(peer.get(selection.context.key, selection.serverUrl)?.receiverId).toBe(id);
	expect(() => peer.receivers.acquire(id)).toThrow("already owns");
	const concurrent = peer.selectForSetup(selection);
	expect(concurrent.assignment.revision).toBe(setup.assignment.revision);
	expect(concurrent.initialization).toBeUndefined();
	expect(peer.receivers.get(id).enabled).toBe(true);
	setup.initialization.release();
	const worker = peer.receivers.acquire(id);
	cleanup.push(worker.release);
	// A retrying CLI must also defer when a background worker already owns discovery.
	expect(store.selectForSetup(selection).initialization).toBeUndefined();
});

test("paused initialization rejects late writes and a new owner resumes the partial baseline", () => {
	const { store, selection } = fixture();
	const setup = store.selectForSetup(selection);
	const id = setup.assignment.receiverId;
	if (!id || !setup.initialization) throw new Error("Expected initialization ownership");
	cleanup.push(setup.initialization.release);
	const owner = setup.initialization.owner;
	const source = { chatId: crypto.randomUUID(), generation: "2026-09-07T00:00:00.000Z", position: "7" };
	store.receivers.recordStreamEvent(id, owner, { type: "hello", identityId: "a", runtimeId: "runtime-a" }, 100);
	store.receivers.recordStreamEvent(id, owner, { type: "source", source }, 100);
	store.setPreference(selection.context.key, selection.serverUrl, "paused");
	expect(store.receivers.recordStreamEvent(id, owner, { type: "initialized" }, 101)).toBe(false);
	expect(store.receivers.get(id).initialDone).toBe(false);
	setup.initialization.release();
	const resumed = store.selectForSetup({ ...selection, preference: "auto" });
	if (!resumed.initialization) throw new Error("Expected recovered ownership");
	cleanup.push(resumed.initialization.release);
	expect(store.receivers.subscriptionRequest(id)).toEqual({ start: "resume", checkpoints: [source] });
	expect(() => store.receivers.recordStreamEvent(id, owner, { type: "initialized" }, 102)).toThrow("no longer owns");
	expect(store.receivers.recordStreamEvent(id, resumed.initialization.owner, { type: "initialized" }, 103)).toBe(true);
	expect(store.receivers.checkpoints(id)).toEqual([source]);
	resumed.initialization.release();
	expect(store.selectForSetup(selection).initialization).toBeUndefined();
});

test("switching a paused server does not wait for another server's endpoint worker", () => {
	const { store, selection } = fixture();
	const first = store.select({ ...selection, preference: "paused" });
	const other = store.select({ ...selection, serverUrl: "https://other.test" });
	if (!first.receiverId || !other.receiverId) throw new Error("Expected receivers");
	const firstId = first.receiverId;
	const worker = store.receivers.acquire(other.receiverId);
	try {
		expect(store.receivers.worker(first.receiverId)).toBeNull();
		expect(() => store.receivers.acquire(firstId)).toThrow("already owns");
		const next = store.select({
			...selection,
			identityId: "b",
			runtimeId: "runtime-b",
			handle: "owner/b",
			preference: "manual",
		});
		expect(next).toMatchObject({ state: "active", identityId: "b" });
		expect(store.receivers.assertWorker(other.receiverId, worker.owner)).toBe(true);
	} finally {
		worker.release();
	}
});

test("an active endpoint permits staging another server paused but not enabling it", () => {
	const { store, selection } = fixture();
	const first = store.select(selection);
	if (!first.receiverId) throw new Error("Expected receiver");
	const worker = store.receivers.acquire(first.receiverId);
	try {
		const otherSelection = { ...selection, serverUrl: "https://other.test", preference: "paused" as const };
		const other = store.select(otherSelection);
		if (!other.receiverId) throw new Error("Expected paused receiver");
		expect(store.receivers.get(other.receiverId).enabled).toBe(false);
		expect(store.receivers.assertWorker(first.receiverId, worker.owner)).toBe(true);
		expect(() => store.select({ ...otherSelection, preference: "auto" })).toThrow();
		expect(store.get(selection.context.key, otherSelection.serverUrl)).toEqual(other);
		expect(store.receivers.get(other.receiverId).enabled).toBe(false);
	} finally {
		worker.release();
	}
});
