import { afterEach, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { CodexDesktopAdapter } from "./codex-desktop";
import { DESKTOP_MAX_FRAME_BYTES } from "./codex-desktop-protocol";
import { CodexDesktopRpc, DesktopFrames, desktopFrame } from "./codex-desktop-rpc";
import { fakeCodexDesktop, type DesktopBehavior } from "./fixtures/fake-codex-desktop";
import type { NativePresentation } from "./offer";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

const presentation: NativePresentation = {
	kind: "notice",
	content: "<yello_events>hello 🟡</yello_events>",
	contextKey: "codex:one",
	noticeId: "notice",
};

async function fixture(threadId = "one") {
	const server = await fakeCodexDesktop();
	cleanup.push(() => server.close());
	const adapter = CodexDesktopAdapter.forSocket(threadId, server.path);
	cleanup.push(() => adapter.close());

	return { server, adapter };
}

test("framing decodes split UTF-8, split headers, and coalesced frames", () => {
	const frames = new DesktopFrames();
	const received: string[] = [];
	const wire = Buffer.concat([desktopFrame("hello 🟡"), desktopFrame("second")]);

	for (let offset = 0; offset < wire.length; offset++)
		frames.read(wire.subarray(offset, offset + 1), (body) => received.push(body));
	frames.read(wire, (body) => received.push(body));
	expect(received).toEqual(["hello 🟡", "second", "hello 🟡", "second"]);
});

test.each([0, DESKTOP_MAX_FRAME_BYTES + 1])("framing refuses invalid length %d before allocating a body", (length) => {
	const header = Buffer.alloc(4);
	header.writeUInt32LE(length);
	expect(() => new DesktopFrames().read(header, () => {})).toThrow("Invalid desktop IPC frame length");
});

test("idle delivery targets the local owner and preserves tool-output trust and inherited settings", async () => {
	const { server, adapter } = await fixture();
	expect(await adapter.submit(presentation)).toEqual({ kind: "success", turnId: "new-turn" });
	expect(server.requests[0]).toMatchObject({
		type: "request",
		method: "initialize",
		version: 0,
		sourceClientId: "initializing-client",
		params: { clientType: "yello" },
	});
	expect(server.requests[1]).toMatchObject({
		method: "thread-owner-discovery",
		version: 1,
		params: { conversationId: "one", hostId: "local" },
	});
	expect(server.requests.find((request) => request.method === "thread-follower-start-turn")).toMatchObject({
		version: 3,
		hostId: "local",
		sourceClientId: "yello-client",
		targetClientId: "desktop-window",
		params: {
			conversationId: "one",
			turnStart: {
				request: {
					threadId: "one",
					input: [],
					toolOutput: { name: "yello_events", namespace: "yello", output: presentation.content },
				},
				context: { writingBlockContextPrepared: true },
			},
		},
	});
	const request = server.requests.find((request) => request.method === "thread-follower-start-turn");
	expect(Object.keys(request?.params ?? {})).toEqual(["conversationId", "turnStart"]);
	expect(request?.params?.turnStart).toEqual({
		request: {
			threadId: "one",
			input: [],
			toolOutput: { name: "yello_events", namespace: "yello", output: presentation.content },
		},
		context: { writingBlockContextPrepared: true },
	});
});

test("active delivery uses the owner's steer handler with toolOutput and no human input", async () => {
	const { server, adapter } = await fixture();
	server.state.thread.threadRuntimeStatus = { type: "active", activeFlags: [] };
	expect(await adapter.submit(presentation)).toEqual({ kind: "success", turnId: "active-turn" });
	const request = server.requests.find((request) => request.method === "thread-follower-steer-turn");
	expect(request).toMatchObject({
		version: 2,
		hostId: "local",
		targetClientId: "desktop-window",
		params: {
			conversationId: "one",
			input: [],
			attachments: [],
			toolOutput: { name: "yello_events", namespace: "yello", output: presentation.content },
			restoreMessage: { cwd: "/workspace", context: { workspaceRoots: ["/workspace"] } },
		},
	});
	expect(server.requests.some((request) => request.method === "thread-follower-start-turn")).toBe(false);
});

test.each([
	{ threadRuntimeStatus: { type: "active", activeFlags: ["waitingOnApproval"] } },
	{ unconfirmedTurnSubmissions: [{ id: "pending" }] },
])("busy state $threadRuntimeStatus is attached but cannot accept delivery", async (state) => {
	const { server, adapter } = await fixture();
	Object.assign(server.state.thread, state);
	await adapter.attach();
	expect(await adapter.ready()).toBe(false);
	expect(await adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
	expect(server.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test("an unloaded desktop task cannot establish a push connection", async () => {
	const { server, adapter } = await fixture();
	server.state.thread.threadRuntimeStatus = { type: "notLoaded" };
	await expect(adapter.attach()).rejects.toMatchObject({ code: "codex_thread_unavailable" });
	expect(server.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test.each([
	{ parentThreadId: "parent" },
	{ source: "subAgent" },
	{ threadSource: { subAgent: { thread_spawn: {} } } },
	{ canAcceptDirectInput: false },
	{ id: "other" },
	{ hostId: "remote" },
])("refuses a non-direct or mismatched destination %j", async (state) => {
	const { server, adapter } = await fixture();
	Object.assign(server.state.thread, state);
	await expect(adapter.attach({ signal: AbortSignal.timeout(500) })).rejects.toBeInstanceOf(Error);
	expect(server.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test("refuses an owner without untrusted input support and a task with no owner", async () => {
	const { server, adapter } = await fixture();
	server.behaviors.set("thread-owner-discovery", [{ kind: "result", value: { supportsUntrustedAppInput: false } }]);
	await expect(adapter.attach()).rejects.toMatchObject({ code: "codex_unsupported_version" });
	const other = CodexDesktopAdapter.forSocket("other", server.path);
	cleanup.push(() => other.close());
	await expect(other.attach()).rejects.toMatchObject({ code: "codex_unavailable" });
});

test("unsupported snapshot versions preserve a terminal failure during attachment", async () => {
	const { server, adapter } = await fixture();
	server.state.streamVersion = 12;
	await expect(adapter.attach()).rejects.toMatchObject({ code: "codex_unsupported_version", disposition: "stop" });
});

test("invalid destination snapshots retain the destination refusal during attachment", async () => {
	const { server, adapter } = await fixture();
	server.state.thread.parentThreadId = "parent";
	await expect(adapter.attach()).rejects.toMatchObject({ code: "delivery_unsupported", disposition: "stop" });
});

test("a protocol change after attachment stops the adapter instead of rediscovering a route", async () => {
	const server = await fakeCodexDesktop();
	cleanup.push(() => server.close());
	const failed = Promise.withResolvers<void>();
	const adapter = CodexDesktopAdapter.forSocket("one", server.path, undefined, () => failed.resolve());
	cleanup.push(() => adapter.close());
	await adapter.attach();
	server.state.streamVersion = 12;
	server.snapshot();
	await failed.promise;
	expect(await adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
	expect(server.requests.filter((request) => request.method === "thread-owner-discovery")).toHaveLength(1);
});

test("patches invalidate readiness, while delayed snapshots cannot overwrite newer revisions", async () => {
	const { server, adapter } = await fixture();
	await adapter.attach();
	const changed = Promise.withResolvers<void>();
	adapter.onReadinessChange(changed.resolve);
	server.state.thread.threadRuntimeStatus = { type: "active", activeFlags: ["waitingOnApproval"] };
	server.patch([["threadRuntimeStatus"]]);
	await changed.promise;
	server.state.snapshots = false;
	const ready = adapter.ready(0, { signal: AbortSignal.timeout(1000) });
	server.snapshot(0);
	await Bun.sleep(10);
	server.snapshot(1);
	expect(await ready).toBe(false);
	server.state.snapshots = true;
	server.state.thread.threadRuntimeStatus = { type: "idle" };
	server.snapshot();
	expect(await adapter.ready(0)).toBe(true);
});

test("irrelevant history patches do not wake delivery, but a revision gap does", async () => {
	const { server, adapter } = await fixture();
	await adapter.attach();
	let changes = 0;
	const gap = Promise.withResolvers<void>();
	adapter.onReadinessChange(() => {
		changes++;
		gap.resolve();
	});
	server.patch([["turns", 0, "items", 0]]);
	await adapter.ready(0);
	expect(changes).toBe(0);
	server.patch([["turns", 0]], 0);
	await gap.promise;
	expect(changes).toBe(1);
});

test("authority fencing rechecks readiness after asynchronous beforeWrite", async () => {
	const { server, adapter } = await fixture();
	const changed = Promise.withResolvers<void>();
	adapter.onReadinessChange(changed.resolve);

	const result = await adapter.submit(presentation, {
		beforeWrite: async () => {
			server.state.thread.threadRuntimeStatus = { type: "active", activeFlags: ["waitingOnApproval"] };
			server.patch([["threadRuntimeStatus"]]);
			await changed.promise;
		},
	});

	expect(result).toMatchObject({ kind: "rejected" });
	expect(server.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test("owner disconnection rediscovers the exact task before targeting a replacement window", async () => {
	const server = await fakeCodexDesktop();
	cleanup.push(() => server.close());
	const disconnected = Promise.withResolvers<void>();
	const adapter = CodexDesktopAdapter.forSocket("one", server.path, undefined, () => disconnected.resolve());
	cleanup.push(() => adapter.close());
	await adapter.attach();
	server.broadcast("client-status-changed", { clientId: "desktop-window", status: "disconnected" }, "router");
	await disconnected.promise;
	server.state.owner = "replacement-window";
	expect(await adapter.submit(presentation)).toMatchObject({ kind: "success" });
	expect(server.requests.filter((request) => request.method === "thread-owner-discovery")).toHaveLength(2);
	expect(server.requests.at(-1)?.targetClientId).toBe("replacement-window");
});

test("unrelated owner, target, and task broadcasts are ignored; owner archive ends this adapter", async () => {
	const server = await fakeCodexDesktop();
	cleanup.push(() => server.close());
	const ended = Promise.withResolvers<void>();
	const adapter = CodexDesktopAdapter.forSocket("one", server.path, ended.resolve);
	cleanup.push(() => adapter.close());
	await adapter.attach();
	server.broadcast("thread-archived", { conversationId: "one", hostId: "local" }, "other-owner");
	server.broadcast("thread-archived", { conversationId: "other", hostId: "local" });
	server.broadcast("thread-archived", { conversationId: "one", hostId: "local" }, server.state.owner, 1, [
		"other-client",
	]);
	expect(await adapter.ready(0)).toBe(true);
	server.broadcast("thread-archived", { conversationId: "one", hostId: "local" });
	await ended.promise;
	await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_thread_unavailable" });
});

const uncertain: DesktopBehavior[] = [
	{ kind: "error", message: "error-handling-request" },
	{ kind: "error", message: "request-timeout" },
	{ kind: "close" },
	{ kind: "block" },
	{ kind: "raw", text: "invalid JSON" },
	{ kind: "result", value: {} },
	{ kind: "result", value: { result: { turn: { id: "other" } } }, owner: "wrong-owner" },
];

test.each(uncertain)("post-dispatch $kind preserves an uncertain outcome", async (behavior) => {
	const { server, adapter } = await fixture();
	await adapter.attach();
	server.behaviors.set("thread-follower-start-turn", [behavior]);
	expect(await adapter.submit(presentation, { deadline: performance.now() + 100 })).toEqual({ kind: "uncertain" });
});

test.each(["no-client-found", "request-version-mismatch", "no-handler-for-request"])(
	"router rejection %s is safe to retry",
	async (message) => {
		const { server, adapter } = await fixture();
		server.behaviors.set("thread-follower-start-turn", [{ kind: "error", message }]);
		expect(await adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
	},
);

test("cancellation before writing prevents delivery and cancellation after writing is uncertain", async () => {
	const { server, adapter } = await fixture();
	const abort = new AbortController();
	await expect(
		adapter.submit(presentation, {
			signal: abort.signal,
			beforeWrite: async () => {
				abort.abort();
			},
		}),
	).rejects.toBeInstanceOf(Error);
	expect(server.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
	server.behaviors.set("thread-follower-start-turn", [{ kind: "block" }]);
	expect(await adapter.submit(presentation, { signal: AbortSignal.timeout(100) })).toEqual({ kind: "uncertain" });
});

test("read-only follower declines discovery and refuses a non-private socket", async () => {
	const { server, adapter } = await fixture();
	await adapter.attach();
	server.discover();
	await adapter.ready(0);
	expect(server.requests.find((request) => request.type === "client-discovery-response")).toMatchObject({
		requestId: "discover",
		response: { canHandle: false },
	});
	chmodSync(server.path, 0o666);
	await expect(
		CodexDesktopRpc.connect(
			server.path,
			() => {},
			() => {},
		),
	).rejects.toMatchObject({ code: "codex_protocol_error", written: false });
});
