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
	expect(store.receivers.dueSources(id, 10_000)[0].position).toBe("42");
	expect(() => store.receivers.assertAssigned(id, first.revision)).toThrow("earlier session assignment");
});

test("an uncertain submitted batch blocks identity switching without changing the active assignment", () => {
	const { store, selection } = fixture();
	const first = store.select(selection);
	if (!first.receiverId) throw new Error("Expected a receiver");
	store.receivers.db
		.query("INSERT INTO inbox VALUES (?,?,?,?,?)")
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
	expect(store.receivers.dueSources("legacy", 10_000)[0].position).toBe("42");
});
