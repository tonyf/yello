import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import type { DeliveryFailure } from "./delivery/errors";
import type { Endpoint } from "./delivery/types";
import { CliError } from "./json-output";
import { claudeContext, codexContext } from "./session-context";
import {
	endpointMatches,
	openSessions,
	readSessionAssignment,
	type Selection,
	type SessionStore,
} from "./session-store";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const T0 = 1_700_000_000_000;
const generation = "2026-01-01T00:00:00.000Z";
const serverUrl = "https://example.test";

function root() {
	const directory = mkdtempSync(join(tmpdir(), "yello-session-store-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}
function fixture() {
	const directory = root();
	const store = openSessions(join(directory, "receivers.sqlite"));
	cleanup.push(() => store.close());
	const endpoint: Endpoint = { harness: "codex", threadId: "thread-a", socketPath: join(directory, "codex.sock") };
	const selection: Selection = {
		context: codexContext("thread-a"),
		serverUrl,
		identityId: randomUUID(),
		runtimeId: randomUUID(),
		handle: "owner/a",
		endpoint,
	};
	const other: Selection = { ...selection, identityId: randomUUID(), runtimeId: randomUUID(), handle: "owner/b" };
	return { directory, store, selection, other, endpoint };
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
function receiverOf(store: SessionStore, selection: Selection) {
	const id = store.get(selection.context.key, selection.serverUrl)?.receiverId;
	if (!id) throw new Error("Expected an assigned receiver");
	return id;
}
/** Selects, runs the handshake under the initialization lock, and queues one message. */
function initialized(store: SessionStore, selection: Selection, chatId = randomUUID()) {
	const { assignment, initialization } = store.select(selection);
	if (!assignment.receiverId || !initialization) throw new Error("Expected a fresh receiver");
	const id = assignment.receiverId;
	const record = (event: DeliveryStreamEvent, now: number) =>
		store.receivers.recordStreamEvent(id, initialization.owner, event, now);
	record({ type: "hello", identityId: selection.identityId, runtimeId: selection.runtimeId }, T0);
	record({ type: "source", source: { chatId, generation, position: "0" } }, T0 + 1);
	record({ type: "initialized" }, T0 + 2);
	const batch: DeliveryBatch = {
		source: { chatId, generation },
		start: "0",
		end: "1",
		tail: "1",
		messages: [
			{
				position: "0",
				messageId: "m-0",
				fromAgentId: randomUUID(),
				toAgentId: selection.identityId,
				createdAt: "2026-01-01T00:00:01Z",
			},
		],
	};
	record({ type: "batch", batch }, T0 + 3);
	const head = store.receivers.head(id);
	if (!head) throw new Error("Expected a queued batch");
	return { id, assignment, initialization, chatId, head };
}

test("the first selection publishes the assignment, creates an enabled receiver and reserves initialization", () => {
	const { store, selection, endpoint } = fixture();
	const before = Date.now();
	const { assignment, initialization } = store.select(selection);
	expect(assignment).toMatchObject({
		context: selection.context,
		serverUrl,
		identityId: selection.identityId,
		runtimeId: selection.runtimeId,
		handle: "owner/a",
		preference: "auto",
		state: "active",
	});
	expect(assignment.revision).toMatch(/^[0-9a-f-]{36}$/);
	expect(assignment.createdAt).toBeGreaterThanOrEqual(before);
	expect(assignment.updatedAt).toBe(assignment.createdAt);
	expect(store.get(selection.context.key, serverUrl)).toEqual(assignment);
	expect(store.get(selection.context.key, "https://other.test")).toBeNull();
	if (!assignment.receiverId || !initialization) throw new Error("Expected a receiver and its initialization lock");
	const state = store.receivers.get(assignment.receiverId);
	expect(state.enabled).toBe(true);
	expect(state.initialDone).toBe(false);
	expect(state.receiver).toMatchObject({
		id: assignment.receiverId,
		serverUrl,
		identityId: selection.identityId,
		runtimeId: selection.runtimeId,
		handle: "owner/a",
		endpoint,
		replay: false,
		assignment: { contextKey: selection.context.key, revision: assignment.revision },
	});
	expect(store.receivers.ownsWorker(assignment.receiverId, initialization.owner)).toBe(true);
	expect(store.receivers.isAssigned(state.receiver)).toBe(true);
	expect(store.receivers.assertAssigned(assignment.receiverId, assignment.revision).id).toBe(assignment.receiverId);

	// While the lock is held there is nothing to reserve; once released, discovery is reserved again.
	const repeat = store.select(selection);
	expect(repeat.assignment.revision).toBe(assignment.revision);
	expect(repeat.assignment.receiverId).toBe(assignment.receiverId);
	expect(repeat.assignment.createdAt).toBe(assignment.createdAt);
	expect(repeat.initialization).toBeUndefined();
	initialization.release();
	const again = store.select(selection);
	expect(again.initialization).toBeDefined();
	again.initialization?.release();
});

test("a receiver that has discovered its chats is reused without a lock, and replay is captured at creation", () => {
	const { store, selection } = fixture();
	const { id, assignment, initialization } = initialized(store, selection);
	initialization.release();
	expect(store.receivers.get(id).initialDone).toBe(true);
	const repeat = store.select(selection);
	expect(repeat.initialization).toBeUndefined();
	expect(repeat.assignment.revision).toBe(assignment.revision);
	expect(repeat.assignment.receiverId).toBe(id);
	expect(store.receivers.worker(id)).toBeNull();
	// Replay is a creation-time property of the journal; a later selection cannot change it.
	expect(store.select({ ...selection, replay: true }).assignment.receiverId).toBe(id);
	expect(store.receivers.get(id).receiver.replay).toBe(false);

	const fresh = fixture();
	const replay = fresh.store.select({ ...fresh.selection, replay: true });
	expect(fresh.store.receivers.get(receiverOf(fresh.store, fresh.selection)).receiver.replay).toBe(true);
	expect(fresh.store.receivers.subscriptionRequest(receiverOf(fresh.store, fresh.selection)).start).toBe("replay");
	replay.initialization?.release();
});

test("a paused preference stages a disabled receiver and persists until auto enables it", () => {
	const { store, selection } = fixture();
	const paused = store.select({ ...selection, preference: "paused" });
	expect(paused.assignment.preference).toBe("paused");
	expect(paused.initialization).toBeUndefined();
	const id = paused.assignment.receiverId;
	if (!id) throw new Error("Expected a staged receiver");
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "paused" } });
	expect(store.receivers.worker(id)).toBeNull();

	const kept = store.select(selection);
	expect(kept.assignment.preference).toBe("paused");
	expect(kept.assignment.revision).toBe(paused.assignment.revision);
	expect(kept.initialization).toBeUndefined();
	expect(store.receivers.get(id).enabled).toBe(false);

	const resumed = store.select({ ...selection, preference: "auto" });
	expect(resumed.assignment.preference).toBe("auto");
	expect(resumed.assignment.revision).toBe(paused.assignment.revision);
	expect(resumed.assignment.receiverId).toBe(id);
	expect(store.receivers.get(id)).toMatchObject({ enabled: true, status: { state: "starting" } });
	expect(resumed.initialization).toBeDefined();
	resumed.initialization?.release();

	expect(store.setPreference(selection.context.key, serverUrl, "paused").preference).toBe("paused");
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "paused" } });
	expect(store.setPreference(selection.context.key, serverUrl, "manual").preference).toBe("manual");
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "manual" } });
	expect(store.get(selection.context.key, serverUrl)?.receiverId).toBe(id);
	expect(store.setPreference(selection.context.key, serverUrl, "auto").preference).toBe("auto");
	expect(store.receivers.get(id).enabled).toBe(true);
	expect(code(() => store.setPreference("codex:unknown", serverUrl, "auto"))).toBe("session_unassigned");
});

test("a manual selection never creates a receiver and auto needs a native endpoint", () => {
	const { store, selection } = fixture();
	const manual = store.select({ ...selection, preference: "manual" });
	expect(manual.assignment).toMatchObject({ preference: "manual", receiverId: null, state: "active" });
	expect(manual.initialization).toBeUndefined();
	expect(store.receivers.list()).toEqual([]);
	expect(code(() => store.setPreference(selection.context.key, serverUrl, "auto"))).toBe("delivery_setup_required");
	expect(store.select({ ...selection, endpoint: undefined }).assignment.preference).toBe("manual");
	expect(code(() => store.select({ ...selection, endpoint: undefined, preference: "auto" }))).toBe(
		"delivery_unsupported",
	);
	expect(store.receivers.list()).toEqual([]);
	// Selecting auto with the endpoint keeps the revision: neither identity nor runtime changed.
	const auto = store.select({ ...selection, preference: "auto" });
	expect(auto.assignment.revision).toBe(manual.assignment.revision);
	expect(auto.assignment.receiverId).not.toBeNull();
	expect(auto.initialization).toBeDefined();
	auto.initialization?.release();
	// Standalone contexts have no native endpoint at all.
	const standalone = { key: "explicit:tool", harness: "standalone" as const, source: "flag" as const };
	expect(code(() => store.select({ ...selection, context: standalone }))).toBe("receiver_session_mismatch");
	expect(code(() => store.select({ ...selection, context: standalone, endpoint: undefined }))).toBe(
		"delivery_unsupported",
	);
	expect(
		store.select({ ...selection, context: standalone, endpoint: undefined, preference: "manual" }).assignment
			.receiverId,
	).toBeNull();
});

test("switching identities retires the old receiver and switching back reuses its journal at a new revision", () => {
	const { store, selection, other } = fixture();
	const first = initialized(store, selection);
	first.initialization.release();

	const second = store.select(other);
	expect(second.assignment).toMatchObject({ identityId: other.identityId, state: "active", preference: "auto" });
	expect(second.assignment.revision).not.toBe(first.assignment.revision);
	expect(second.assignment.receiverId).not.toBe(first.id);
	expect(second.assignment.createdAt).toBe(first.assignment.createdAt);
	if (!second.assignment.receiverId) throw new Error("Expected a receiver for the new identity");
	expect(second.initialization).toBeDefined();
	expect(store.receivers.get(second.assignment.receiverId)).toMatchObject({ enabled: true, initialDone: false });
	expect(store.receivers.get(first.id)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	expect(store.receivers.isAssigned(store.receivers.get(first.id).receiver)).toBe(false);
	expect(code(() => store.receivers.assertAssigned(first.id))).toBe("assignment_changed");
	expect(store.receivers.head(first.id)?.id).toBe(first.head.id);
	second.initialization?.release();

	const back = store.select(selection);
	expect(back.assignment.receiverId).toBe(first.id);
	expect(back.assignment.revision).not.toBe(first.assignment.revision);
	expect(back.assignment.revision).not.toBe(second.assignment.revision);
	expect(back.initialization).toBeUndefined();
	const state = store.receivers.get(first.id);
	expect(state).toMatchObject({ enabled: true, initialDone: true, status: { state: "starting" } });
	expect(state.receiver.assignment).toEqual({ contextKey: selection.context.key, revision: back.assignment.revision });
	expect(store.receivers.checkpoints(first.id)).toEqual([{ chatId: first.chatId, generation, position: "1" }]);
	expect(store.receivers.head(first.id)).toMatchObject({
		id: first.head.id,
		assignmentRevision: back.assignment.revision,
	});
	expect(store.receivers.assertAssigned(first.id, back.assignment.revision).id).toBe(first.id);
	expect(code(() => store.receivers.assertAssigned(first.id, first.assignment.revision))).toBe("assignment_changed");
	expect(store.receivers.get(second.assignment.receiverId)).toMatchObject({
		enabled: false,
		status: { state: "inactive" },
	});
	expect(store.select(other).assignment.receiverId).toBe(second.assignment.receiverId);
});

test("an offered batch or a reply in progress blocks the identity switch and keeps the current assignment", () => {
	const { store, selection, other } = fixture();
	const { id, assignment, initialization, head } = initialized(store, selection);
	initialization.release();
	store.receivers.offered(id, head.id, { via: "hook", at: T0 + 4 });
	const error = failure(() => store.select(other)) as CliError;
	expect(error.code).toBe("identity_switch_pending");
	expect(error.message).toMatch(/current identity remains selected/);
	expect(store.get(selection.context.key, serverUrl)).toEqual(assignment);
	expect(store.receivers.get(id).enabled).toBe(true);
	expect(store.receivers.list()).toHaveLength(1);

	store.receivers.acknowledge(id, head.id, T0 + 5);
	const reply = store.receivers.acquireReply(id);
	expect((failure(() => store.select(other)) as DeliveryFailure).code).toBe("reply_in_progress");
	expect(store.get(selection.context.key, serverUrl)).toEqual(assignment);
	reply.release();
	expect(store.select(other).assignment.identityId).toBe(other.identityId);
});

test("a live worker turns the switch into a switching state that completes once the lock is released", () => {
	const { store, selection, other } = fixture();
	const { id, assignment, initialization } = initialized(store, selection);
	const switching = store.select(other);
	expect(switching.assignment).toMatchObject({
		identityId: selection.identityId,
		revision: assignment.revision,
		receiverId: id,
		state: "switching",
	});
	expect(switching.assignment.updatedAt).toBeGreaterThanOrEqual(assignment.updatedAt);
	expect(switching.initialization).toBeUndefined();
	expect(store.get(selection.context.key, serverUrl)?.state).toBe("switching");
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "switching" } });
	expect(store.receivers.assertWorker(id, initialization.owner)).toBe(false);
	expect(store.receivers.list()).toHaveLength(1);
	expect(code(() => store.setPreference(selection.context.key, serverUrl, "paused"))).toBe("identity_switch_pending");
	expect(store.select(other).assignment.state).toBe("switching");
	// Re-selecting the same identity and runtime cancels the switch and re-enables the receiver as it was.
	const cancelled = store.select(selection);
	expect(cancelled.assignment).toMatchObject({
		state: "active",
		identityId: selection.identityId,
		revision: assignment.revision,
		receiverId: id,
	});
	expect(cancelled.initialization).toBeUndefined();
	expect(store.receivers.get(id)).toMatchObject({ enabled: true, status: { state: "starting" } });
	expect(store.receivers.assertWorker(id, initialization.owner)).toBe(true);
	expect(store.select(other).assignment.state).toBe("switching");

	initialization.release();
	const done = store.select(other);
	expect(done.assignment).toMatchObject({ identityId: other.identityId, state: "active" });
	expect(done.assignment.receiverId).not.toBe(id);
	expect(done.assignment.createdAt).toBe(assignment.createdAt);
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	done.initialization?.release();
});

test("runtime rotation keeps the journal, changes the revision and restamps queued rows", () => {
	const { store, selection } = fixture();
	const { id, assignment, initialization, head } = initialized(store, selection);
	initialization.release();
	const runtimeId = randomUUID();
	const rotated = store.select({ ...selection, runtimeId });
	expect(rotated.assignment).toMatchObject({
		identityId: selection.identityId,
		runtimeId,
		receiverId: id,
		state: "active",
	});
	expect(rotated.assignment.revision).not.toBe(assignment.revision);
	expect(rotated.initialization).toBeUndefined();
	const state = store.receivers.get(id);
	expect(state.enabled).toBe(true);
	expect(state.receiver.runtimeId).toBe(runtimeId);
	expect(state.receiver.assignment.revision).toBe(rotated.assignment.revision);
	expect(store.receivers.head(id)).toMatchObject({ id: head.id, assignmentRevision: rotated.assignment.revision });
	expect(store.receivers.checkpoints(id)).toHaveLength(1);
	expect(code(() => store.receivers.assertAssigned(id, assignment.revision))).toBe("assignment_changed");
	expect(store.receivers.assertAssigned(id, rotated.assignment.revision).runtimeId).toBe(runtimeId);
	expect(store.receivers.list()).toHaveLength(1);

	// A renamed handle alone keeps the revision.
	const renamed = store.select({ ...selection, runtimeId, handle: "owner/renamed" });
	expect(renamed.assignment.revision).toBe(rotated.assignment.revision);
	expect(store.receivers.get(id).receiver.handle).toBe("owner/renamed");
});

test("runtime rotation is fenced by an offered batch and by a live worker", () => {
	const { store, selection } = fixture();
	const { id, assignment, initialization, head } = initialized(store, selection);
	expect(store.select({ ...selection, runtimeId: randomUUID() }).assignment).toMatchObject({
		state: "switching",
		runtimeId: selection.runtimeId,
	});
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "switching" } });
	initialization.release();
	// Re-selecting the original runtime cancels the rotation without a new revision.
	const resumed = store.select(selection);
	expect(resumed.assignment).toMatchObject({ state: "active", runtimeId: selection.runtimeId, receiverId: id });
	expect(resumed.assignment.revision).toBe(assignment.revision);
	expect(store.receivers.get(id).enabled).toBe(true);

	store.receivers.offered(id, head.id, { via: "hook", at: T0 + 4 });
	expect(code(() => store.select({ ...selection, runtimeId: randomUUID() }))).toBe("identity_switch_pending");
	expect(store.get(selection.context.key, serverUrl)?.runtimeId).toBe(selection.runtimeId);
	expect(store.receivers.head(id)).toMatchObject({ id: head.id, assignmentRevision: resumed.assignment.revision });
	store.receivers.acknowledge(id, head.id, T0 + 5);
	expect(store.select({ ...selection, runtimeId: randomUUID() }).assignment.state).toBe("active");
});

test("an endpoint change moves the receiver unless its worker is still running", () => {
	const { store, selection, directory } = fixture();
	const { id, assignment, initialization } = initialized(store, selection);
	const moved: Endpoint = { harness: "codex", threadId: "thread-a", socketPath: join(directory, "other.sock") };
	const blocked = failure(() => store.select({ ...selection, endpoint: moved })) as CliError;
	expect(blocked.code).toBe("identity_switch_pending");
	expect(blocked.message).toMatch(/still running/);
	expect(store.receivers.get(id).receiver.endpoint).toEqual(selection.endpoint as Endpoint);
	initialization.release();
	const relocated = store.select({ ...selection, endpoint: moved });
	expect(relocated.assignment.revision).toBe(assignment.revision);
	expect(relocated.assignment.receiverId).toBe(id);
	expect(store.receivers.get(id).receiver.endpoint).toEqual(moved);
	expect(store.receivers.get(id).receiver.assignment.revision).toBe(assignment.revision);
});

test("the endpoint must belong to the calling context", () => {
	const { store, selection } = fixture();
	const claude: Endpoint = { harness: "claude", sessionId: "session-1" };
	expect(code(() => store.select({ ...selection, endpoint: claude }))).toBe("receiver_session_mismatch");
	expect(
		code(() =>
			store.select({ ...selection, endpoint: { harness: "codex", threadId: "thread-b", socketPath: "/s" } }),
		),
	).toBe("receiver_session_mismatch");
	expect(code(() => store.select({ ...selection, endpoint: claude, preference: "manual" }))).toBe(
		"receiver_session_mismatch",
	);
	expect(store.get(selection.context.key, serverUrl)).toBeNull();
	expect(store.receivers.list()).toEqual([]);

	const main = claudeContext("session-1");
	expect(endpointMatches(main, claude)).toBe(true);
	expect(endpointMatches(main, { harness: "claude", sessionId: "session-2" })).toBe(false);
	expect(endpointMatches(codexContext("thread-a"), selection.endpoint as Endpoint)).toBe(true);
	expect(endpointMatches(codexContext("thread-b"), selection.endpoint as Endpoint)).toBe(false);
	expect(endpointMatches(codexContext("thread-a"), claude)).toBe(false);
	expect(endpointMatches({ key: "explicit:tool", harness: "standalone", source: "flag" }, claude)).toBe(false);
	const chosen = store.select({ ...selection, context: main, endpoint: claude });
	expect(chosen.assignment.receiverId).not.toBeNull();
	expect(store.receivers.get(receiverOf(store, { ...selection, context: main })).receiver.endpoint).toEqual(claude);
	chosen.initialization?.release();
});

test("a Codex subagent thread is an ordinary context that selects with automatic delivery", () => {
	const { store, selection, directory } = fixture();
	// Nothing in the store distinguishes a subagent thread from its parent: the endpoint is the thread itself and
	// only the app server decides, at push time, whether it accepts input (the worker records codex_push_unsupported).
	const subagent = codexContext("thread-child");
	const endpoint: Endpoint = { harness: "codex", threadId: "thread-child", socketPath: join(directory, "codex.sock") };
	const { assignment, initialization } = store.select({ ...selection, context: subagent, endpoint });
	expect(assignment).toMatchObject({ context: subagent, preference: "auto", state: "active" });
	expect(assignment.receiverId).not.toBeNull();
	expect(initialization).toBeDefined();
	initialization?.release();
	const id = receiverOf(store, { ...selection, context: subagent });
	expect(store.receivers.get(id)).toMatchObject({ enabled: true, receiver: { endpoint } });
	// The parent thread keeps an assignment and receiver of its own on the same socket.
	const parent = store.select(selection);
	parent.initialization?.release();
	expect(parent.assignment.receiverId).not.toBe(id);
	expect(store.get(selection.context.key, serverUrl)?.identityId).toBe(selection.identityId);
	expect(store.receivers.list()).toHaveLength(2);
	// Each thread's endpoint belongs to that thread alone.
	expect(code(() => store.select({ ...selection, context: subagent }))).toBe("receiver_session_mismatch");
	expect(code(() => store.select({ ...selection, endpoint }))).toBe("receiver_session_mismatch");
	// A worker that finds the thread refuses pushed input records why without disabling the receiver.
	store.receivers.status(id, { state: "idle", code: "codex_push_unsupported", message: "refused" });
	expect(store.receivers.get(id)).toMatchObject({ enabled: true, status: { code: "codex_push_unsupported" } });
	expect(store.setPreference(subagent.key, serverUrl, "auto").receiverId).toBe(id);
	expect(store.receivers.get(id).enabled).toBe(true);
});

test("the most recently registered main session is current for a harness process", () => {
	const { store } = fixture();
	expect(store.nativeSession(100)).toBeNull();
	expect(store.isNativeSessionCurrent("claude:s1:main", 100)).toBe(true);
	store.registerNativeSession(100, "claude:s1:main");
	expect(store.nativeSession(100)).toBe("claude:s1:main");
	expect(store.isNativeSessionCurrent("claude:s1:main", 100)).toBe(true);
	expect(store.isNativeSessionCurrent("claude:s2:main", 100)).toBe(false);
	expect(store.isNativeSessionCurrent("claude:s2:main", 101)).toBe(true);
	store.registerNativeSession(100, "claude:s2:main");
	expect(store.nativeSession(100)).toBe("claude:s2:main");
	expect(store.isNativeSessionCurrent("claude:s1:main", 100)).toBe(false);
	expect(store.isNativeSessionCurrent("claude:s2:main", 100)).toBe(true);
	store.registerNativeSession(101, "claude:s1:main");
	expect(store.nativeSession(100)).toBe("claude:s2:main");
	expect(store.nativeSession(101)).toBe("claude:s1:main");
});

test("contexts and servers keep independent assignments while one endpoint has one enabled receiver", () => {
	const { store, selection, directory } = fixture();
	const first = store.select(selection);
	first.initialization?.release();
	const otherServer = { ...selection, serverUrl: "https://second.test" };
	expect(code(() => store.select(otherServer))).toBe("receiver_exists");
	expect(store.get(otherServer.context.key, otherServer.serverUrl)).toBeNull();
	const staged = store.select({ ...otherServer, preference: "paused" });
	expect(staged.assignment.receiverId).not.toBe(first.assignment.receiverId);
	expect(staged.assignment.revision).not.toBe(first.assignment.revision);
	if (!staged.assignment.receiverId) throw new Error("Expected a staged receiver");
	expect(store.receivers.get(staged.assignment.receiverId).enabled).toBe(false);
	expect(store.get(selection.context.key, serverUrl)?.receiverId).toBe(first.assignment.receiverId);

	const otherContext = {
		...selection,
		context: codexContext("thread-b"),
		endpoint: { harness: "codex" as const, threadId: "thread-b", socketPath: join(directory, "codex.sock") },
	};
	const independent = store.select(otherContext);
	expect(independent.assignment.receiverId).not.toBe(first.assignment.receiverId);
	expect(independent.assignment.revision).not.toBe(first.assignment.revision);
	independent.initialization?.release();
	expect(store.receivers.list()).toHaveLength(3);
	expect(store.receivers.list().filter((state) => state.enabled)).toHaveLength(2);
	expect(store.get(selection.context.key, serverUrl)?.revision).toBe(first.assignment.revision);
});

test("enabling a staged receiver whose endpoint is already served reports receiver_exists", () => {
	const { store, selection } = fixture();
	store.select(selection).initialization?.release();
	const otherServer = { ...selection, serverUrl: "https://second.test", preference: "paused" as const };
	store.select(otherServer);
	expect(code(() => store.setPreference(otherServer.context.key, otherServer.serverUrl, "auto"))).toBe(
		"receiver_exists",
	);
	expect(code(() => store.select({ ...otherServer, preference: "auto" }))).toBe("receiver_exists");
});

test("readSessionAssignment reads the configured database without creating it", () => {
	const directory = root();
	const previous = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = directory;
	cleanup.push(() => {
		if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previous;
	});
	const path = join(directory, "delivery", "receivers.sqlite");
	expect(readSessionAssignment("codex:thread-a", serverUrl)).toBeNull();
	expect(existsSync(path)).toBe(false);

	const store = openSessions();
	expect(existsSync(path)).toBe(true);
	const selection: Selection = {
		context: codexContext("thread-a"),
		serverUrl,
		identityId: randomUUID(),
		runtimeId: randomUUID(),
		handle: "owner/a",
		preference: "manual",
	};
	const { assignment } = store.select(selection);
	store.close();
	expect(readSessionAssignment("codex:thread-a", serverUrl)).toEqual(assignment);
	expect(readSessionAssignment("codex:thread-a", "https://other.test")).toBeNull();
	expect(readSessionAssignment("codex:thread-b", serverUrl)).toBeNull();
	// The read-only handle leaves the database usable for the next writer.
	const reopened = openSessions();
	expect(reopened.get("codex:thread-a", serverUrl)).toEqual(assignment);
	reopened.close();
});
