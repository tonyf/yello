import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertCodexDestination, CodexAdapter, supportsActiveTurnDelivery } from "./codex";
import { type CodexConnection, CodexRpc, CodexRpcError, type Notify } from "./codex-rpc";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { Envelope, Probe } from "./types";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

const THREAD = "thread-1";
const envelope: Envelope = {
	kind: "messages",
	assignmentRevision: "revision",
	id: "batch-1",
	receiverId: "00000000-0000-4000-8000-000000000001",
	identityId: "00000000-0000-4000-8000-000000000003",
	createdAt: 10_000,
	batch: {
		source: { chatId: "00000000-0000-4000-8000-00000000c0de", generation: "2026-09-07T00:00:00.000Z" },
		start: "0",
		end: "1",
		tail: "1",
		messages: [
			{
				position: "0",
				messageId: "message-1",
				fromAgentId: "00000000-0000-4000-8000-0000000000ee",
				toAgentId: "00000000-0000-4000-8000-000000000003",
				createdAt: "2026-09-07T00:00:00.000Z",
			},
		],
	},
};
const probe: Probe = {
	kind: "probe",
	id: "probe-1",
	receiverId: envelope.receiverId,
	identityId: envelope.identityId,
	createdAt: 10_000,
	assignmentRevision: "revision",
	connectionGeneration: "generation-1",
};

type Handler = (params: Record<string, unknown>) => unknown;
/** An in-memory app-server connection: the adapter's connect factory returns it instead of opening a socket. */
function fakeCodex() {
	const requests: { method: string; params: Record<string, unknown> }[] = [];
	const state = {
		now: 10_000,
		status: "idle",
		version: undefined as string | undefined,
		destination: {} as Record<string, unknown>,
		turn: { id: "turn-1" } as unknown,
		pages: [[{ id: THREAD }]] as Record<string, unknown>[][],
		connectError: undefined as Error | undefined,
		connects: 0,
		closes: 0,
	};
	const handlers: Record<string, Handler> = {
		"thread/list": ({ cursor }) => {
			const index = typeof cursor === "string" ? Number(cursor.slice("page-".length)) : 0;
			const last = index >= state.pages.length - 1;
			return { data: state.pages[index] ?? [], nextCursor: last ? null : `page-${index + 1}` };
		},
		"thread/read": () => ({ thread: { id: THREAD, status: { type: state.status }, ...state.destination } }),
		"thread/resume": () => ({}),
		"turn/start": () => ({ turn: state.turn }),
	};
	let notify: Notify = () => {};
	let disconnected = () => {};
	const connection: CodexConnection = {
		get serverVersion() {
			return state.version;
		},
		async request<T>(method: string, params: unknown) {
			requests.push({ method, params: params as Record<string, unknown> });
			const handler = handlers[method];
			if (!handler) throw new Error(`Unexpected request ${method}`);
			return handler(params as Record<string, unknown>) as T;
		},
		close() {
			state.closes++;
		},
	};
	const adapter = new CodexAdapter(
		THREAD,
		async (n, d) => {
			state.connects++;
			if (state.connectError) throw state.connectError;
			notify = n;
			disconnected = d;
			return connection;
		},
		() => state.now,
	);
	cleanup.push(() => adapter.close());
	return {
		adapter,
		requests,
		state,
		handlers,
		calls: (method: string) => requests.filter((request) => request.method === method),
		notify: (method: string, params: unknown) => notify(method, params),
		disconnect: () => disconnected(),
	};
}

describe("assertCodexDestination", () => {
	test.each([
		{ canAcceptDirectInput: false },
		{ parentThreadId: "parent" },
		{ source: { subAgent: { kind: "review" } } },
	])("rejects the subagent shape %j", (thread) => {
		expect(() => assertCodexDestination(thread)).toThrow(
			expect.objectContaining({ code: "delivery_unsupported", disposition: "stop" }),
		);
	});
	test.each([
		{},
		{ canAcceptDirectInput: null, parentThreadId: null },
		{ source: { cli: {} } },
		{ source: "cli" },
	])("accepts the top-level shape %j", (thread) => {
		expect(() => assertCodexDestination(thread)).not.toThrow();
	});
});

describe("supportsActiveTurnDelivery", () => {
	test.each([
		["0.153.4", true],
		["0.153.3", false],
		["0.153.10", true],
		["0.154.0", true],
		["1.0.0", true],
		["0.152.99", false],
		["0.153", false],
		[undefined, false],
	])("%s -> %p", (version, expected) => {
		expect(supportsActiveTurnDelivery(version)).toBe(expected);
	});
});

describe("connection", () => {
	test("connects once, verifies the task, resumes it without changing settings, and stamps a generation", async () => {
		const f = fakeCodex();
		expect(f.adapter.connectionGeneration).toBeUndefined();
		expect(await f.adapter.ready()).toBe(true);
		expect(await f.adapter.ready()).toBe(true);
		expect(f.state.connects).toBe(1);
		expect(f.requests.map((request) => request.method)).toEqual([
			"thread/list",
			"thread/resume",
			"thread/read",
			"thread/read",
		]);
		expect(f.calls("thread/list")[0]?.params).toEqual({
			archived: false,
			sourceKinds: expect.arrayContaining(["cli", "vscode", "appServer", "subAgent"]),
			limit: 100,
			cursor: null,
		});
		expect(f.calls("thread/resume")[0]?.params).toEqual({ threadId: THREAD, excludeTurns: true });
		expect(f.calls("thread/read")[0]?.params).toEqual({ threadId: THREAD, includeTurns: false });
		expect(f.adapter.connectionGeneration).toMatch(/^[0-9a-f-]{36}$/);
	});
	test("pages through thread/list until the task appears", async () => {
		const f = fakeCodex();
		f.state.pages = [[{ id: "a" }], [{ id: "b" }, { id: "c" }], [{ id: THREAD }]];
		expect(await f.adapter.ready()).toBe(true);
		expect(f.calls("thread/list").map((request) => request.params.cursor)).toEqual([null, "page-1", "page-2"]);
	});
	test("stops when the task is not listed and closes the connection", async () => {
		const f = fakeCodex();
		f.state.pages = [[{ id: "a" }], [{ id: "b" }]];
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_unavailable", disposition: "stop" });
		expect(f.calls("thread/list")).toHaveLength(2);
		expect(f.calls("thread/resume")).toHaveLength(0);
		expect(f.state.closes).toBe(1);
		expect(f.adapter.connectionGeneration).toBeUndefined();
	});
	test("stops paging when the server repeats a cursor", async () => {
		const f = fakeCodex();
		f.handlers["thread/list"] = () => ({ data: [{ id: "other" }], nextCursor: "page-1" });
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_unavailable" });
		expect(f.calls("thread/list")).toHaveLength(2);
	});
	test("stops when the listed task is a subagent", async () => {
		const f = fakeCodex();
		f.state.pages = [[{ id: THREAD, parentThreadId: "parent" }]];
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported", disposition: "stop" });
		expect(f.calls("thread/resume")).toHaveLength(0);
		expect(f.state.closes).toBe(1);
	});
	test("propagates a connect failure and retries the connection later", async () => {
		const f = fakeCodex();
		f.state.connectError = new DeliveryFailure("no socket", "codex_unavailable", "retry");
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({
			code: "codex_unavailable",
			disposition: "retry",
		});
		expect(f.adapter.connectionGeneration).toBeUndefined();
		f.state.connectError = undefined;
		expect(await f.adapter.submit(envelope)).toMatchObject({ turnId: "turn-1" });
		expect(f.state.connects).toBe(2);
	});
	test("closes a failed resume and surfaces the RPC error", async () => {
		const f = fakeCodex();
		f.handlers["thread/resume"] = () => {
			throw new CodexRpcError(-32602, "bad resume");
		};
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_rpc_error", disposition: "stop" });
		expect(f.state.closes).toBe(1);
	});
	test("reconnects with a new generation after the transport disconnects", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		const first = f.adapter.connectionGeneration;
		f.disconnect();
		expect(f.adapter.connectionGeneration).toBeUndefined();
		await f.adapter.ready();
		expect(f.state.connects).toBe(2);
		expect(f.calls("thread/resume")).toHaveLength(2);
		expect(f.adapter.connectionGeneration).toBeDefined();
		expect(f.adapter.connectionGeneration).not.toBe(first);
	});
	test("close releases the connection and readiness; the next call reconnects", async () => {
		const f = fakeCodex();
		expect(await f.adapter.ready(5000)).toBe(true);
		await f.adapter.close();
		expect(f.state.closes).toBe(1);
		expect(f.adapter.connectionGeneration).toBeUndefined();
		f.state.status = "active";
		expect(await f.adapter.ready(5000)).toBe(false);
		expect(f.state.connects).toBe(2);
	});
});

describe("ready", () => {
	test("an idle task is ready regardless of server version", async () => {
		const f = fakeCodex();
		expect(await f.adapter.ready()).toBe(true);
	});
	test.each([
		[undefined, false],
		["0.153.3", false],
		["0.153.4", true],
		["0.154.0", true],
	])("an active task with server version %s is ready: %p", async (version, expected) => {
		const f = fakeCodex();
		f.state.status = "active";
		f.state.version = version;
		expect(await f.adapter.ready()).toBe(expected);
	});
	test.each(["notLoaded", "systemError", "unknown"])("status %s stops the receiver", async (status) => {
		const f = fakeCodex();
		f.state.status = status;
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_unavailable", disposition: "stop" });
	});
	test("a different task in the read reply stops the receiver", async () => {
		const f = fakeCodex();
		f.handlers["thread/read"] = () => ({ thread: { id: "someone-else", status: { type: "idle" } } });
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_mismatch", disposition: "stop" });
	});
	test.each([
		{ canAcceptDirectInput: false },
		{ parentThreadId: "parent" },
		{ source: { subAgent: {} } },
	])("a task that became a subagent (%j) stops the receiver", async (destination) => {
		const f = fakeCodex();
		f.state.destination = destination;
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported", disposition: "stop" });
		await expect(f.adapter.submit(envelope)).resolves.toMatchObject({ via: "codex" });
		// submit does not re-check readiness; the engine calls ready() first.
	});
	test("cached readiness is reused within maxAgeMs and never for a fresh check", async () => {
		const f = fakeCodex();
		expect(await f.adapter.ready(5000)).toBe(true);
		f.state.status = "active";
		expect(await f.adapter.ready(5000)).toBe(true);
		expect(await f.adapter.ready()).toBe(false);
		f.state.status = "idle";
		expect(await f.adapter.ready(5000)).toBe(false);
		f.state.now += 4999;
		expect(await f.adapter.ready(5000)).toBe(false);
		f.state.now += 1;
		expect(await f.adapter.ready(5000)).toBe(true);
		expect(f.calls("thread/read")).toHaveLength(3);
	});
	test("notifications for this task invalidate cached readiness; other tasks do not", async () => {
		const f = fakeCodex();
		await f.adapter.ready(5000);
		f.state.status = "active";
		f.notify("thread/status/changed", { threadId: "other" });
		expect(await f.adapter.ready(5000)).toBe(true);
		f.notify("item/agentMessage/delta", { threadId: THREAD, delta: "text" });
		expect(await f.adapter.ready(5000)).toBe(false);
		f.notify("turn/completed", {});
		expect(await f.adapter.ready(5000)).toBe(false);
		expect(f.calls("thread/read")).toHaveLength(2);
	});
	test("a disconnect invalidates cached readiness", async () => {
		const f = fakeCodex();
		await f.adapter.ready(5000);
		f.state.status = "active";
		f.disconnect();
		expect(await f.adapter.ready(5000)).toBe(false);
	});
});

describe("submit", () => {
	test("starts a turn carrying the event as tool output and returns its receipt", async () => {
		const f = fakeCodex();
		f.state.now = 42_000;
		expect(await f.adapter.submit(envelope)).toEqual({ via: "codex", at: 42_000, turnId: "turn-1" });
		expect(f.calls("turn/start")[0]?.params).toEqual({
			threadId: THREAD,
			input: [],
			toolOutput: { name: "yello_events", namespace: "yello", output: deliveryContent(envelope) },
		});
		expect(JSON.parse(deliveryContent(envelope))).toMatchObject({ type: "yello.delivery", batchId: "batch-1" });
	});
	test("submits readiness probes the same way", async () => {
		const f = fakeCodex();
		expect(await f.adapter.submit(probe)).toMatchObject({ via: "codex", turnId: "turn-1" });
		const output = (f.calls("turn/start")[0]?.params.toolOutput as { output: string }).output;
		expect(JSON.parse(output)).toMatchObject({ type: "yello.probe", connectionGeneration: "generation-1" });
	});
	test.each([
		[-32001, "retry"],
		[-32600, "stop"],
		[-32602, "stop"],
		[1, "stop"],
	])("a JSON-RPC error %i keeps the event queued with disposition %s", async (rpcCode, disposition) => {
		const f = fakeCodex();
		f.handlers["turn/start"] = () => {
			throw new CodexRpcError(rpcCode, `rpc ${rpcCode}`);
		};
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({
			code: "codex_rejected",
			disposition,
			message: `rpc ${rpcCode}`,
		});
	});
	test("a transport failure after the request was written is an uncertain offer", async () => {
		const f = fakeCodex();
		f.state.now = 7_000;
		f.handlers["turn/start"] = () => {
			throw new DeliveryFailure("Codex connection closed.", "codex_unavailable", "retry");
		};
		expect(await f.adapter.submit(envelope)).toEqual({ via: "codex", at: 7_000, uncertain: true });
	});
	test("an unclassified error propagates unchanged", async () => {
		const f = fakeCodex();
		const boom = new TypeError("bug");
		f.handlers["turn/start"] = () => {
			throw boom;
		};
		await expect(f.adapter.submit(envelope)).rejects.toBe(boom);
	});
	test("a turn without an id is a definitive rejection, not an uncertain offer", async () => {
		const f = fakeCodex();
		f.state.turn = {};
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({ code: "codex_rejected", disposition: "stop" });
	});
});

describe("failed", () => {
	test("reports a lost offer only from a failed or interrupted completion of its turn", async () => {
		const f = fakeCodex();
		const offer = await f.adapter.submit(envelope);
		expect(f.adapter.failed(offer)).toBe(false);
		f.notify("turn/completed", { threadId: "other", turn: { id: "turn-1", status: "failed" } });
		expect(f.adapter.failed(offer)).toBe(false);
		f.notify("turn/completed", { threadId: THREAD, turn: { id: "turn-1", status: "completed" } });
		expect(f.adapter.failed(offer)).toBe(false);
		f.notify("turn/completed", { threadId: THREAD, turn: { id: "turn-1", status: "failed" } });
		expect(f.adapter.failed(offer)).toBe(true);
		f.notify("turn/completed", { threadId: THREAD, turn: { id: "turn-1", status: "interrupted" } });
		expect(f.adapter.failed(offer)).toBe(true);
		expect(f.adapter.failed({ via: "codex", at: 0, turnId: "turn-2" })).toBe(false);
		expect(f.adapter.failed({ via: "codex", at: 0, uncertain: true })).toBe(false);
		expect(f.adapter.failed({ via: "hook", at: 0 })).toBe(false);
	});
});

describe("archived", () => {
	test("an archive notification stops readiness and submission", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.notify("thread/archived", { threadId: "other" });
		expect(await f.adapter.ready()).toBe(true);
		f.notify("thread/archived", { threadId: THREAD });
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_archived", disposition: "stop" });
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({ code: "codex_archived", disposition: "stop" });
		expect(f.calls("turn/start")).toHaveLength(0);
	});
	test("rechecks the listing after reconnect and never resumes an archived task", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.disconnect();
		f.state.pages = [[]];
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_unavailable" });
		expect(f.calls("thread/resume")).toHaveLength(1);
	});
});

/** A fake app server on a Unix socket; `%` in the path exercises the private alias in CodexRpc.connect. */
function appServer(options: { silent?: boolean } = {}) {
	// Unix socket paths are limited to about 100 bytes, so the server lives in the OS temp directory.
	const directory = mkdtempSync(join(tmpdir(), "yello-codex-%-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const path = join(directory, "control.sock");
	const received: Record<string, unknown>[] = [];
	type Socket = { send(data: string): unknown };
	const send = (socket: Socket, message: Record<string, unknown>) =>
		socket.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
	// Methods absent here ("hang") never get an answer.
	const answers: Record<string, (socket: Socket, id: unknown) => void> = {
		initialize: (socket, id) => send(socket, { id, result: { userAgent: "codex-app-server/0.153.4 (darwin)" } }),
		"thread/list": (socket, id) => send(socket, { id, result: { data: [{ id: THREAD }], nextCursor: null } }),
		"thread/resume": (socket, id) => send(socket, { id, result: {} }),
		"thread/read": (socket, id) => send(socket, { id, result: { thread: { id: THREAD, status: { type: "idle" } } } }),
		inspect: (socket, id) => {
			send(socket, { id: 500, method: "item/commandExecution/requestApproval" });
			send(socket, { method: "turn/completed", params: { threadId: THREAD } });
			send(socket, { id, result: { ok: true } });
		},
		busy: (socket, id) => send(socket, { id, error: { code: -32001, message: "overloaded" } }),
		oversized: (socket) => socket.send("x".repeat(4 * 1024 * 1024 + 1)),
	};
	const server = Bun.serve({
		unix: path,
		fetch(request, server) {
			if (server.upgrade(request)) return undefined as unknown as Response;
			return new Response("bad", { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const message = JSON.parse(String(data));
				received.push(message);
				if (!options.silent) answers[message.method]?.(socket, message.id);
			},
		},
	});
	cleanup.push(() => server.stop(true));
	return { path, received };
}

describe("CodexRpc over a Unix socket", () => {
	test("initializes, reads the server version, routes notifications, ignores server requests, and maps errors", async () => {
		const { path, received } = appServer();
		const notifications: [string, unknown][] = [];
		const disconnected = Promise.withResolvers<void>();
		const rpc = await CodexRpc.connect(
			path,
			(method, params) => notifications.push([method, params]),
			disconnected.resolve,
			1000,
		);
		cleanup.push(() => rpc.close());
		expect(rpc.serverVersion).toBe("0.153.4");
		expect(received[0]).toMatchObject({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { clientInfo: { name: "yello_delivery" }, capabilities: { experimentalApi: true } },
		});
		expect(received[1]).toEqual({ jsonrpc: "2.0", method: "initialized" });
		await expect(rpc.request("inspect", {})).resolves.toEqual({ ok: true });
		expect(notifications).toEqual([["turn/completed", { threadId: THREAD }]]);
		await expect(rpc.request("busy", {})).rejects.toMatchObject({
			code: "codex_rpc_error",
			rpcCode: -32001,
			disposition: "retry",
			message: "overloaded",
		});
		// The client never answers the server's approval request; that belongs to the user's native client.
		expect(received.every((message) => typeof message.method === "string")).toBe(true);
		await expect(rpc.request("oversized", {})).rejects.toMatchObject({
			code: "codex_unavailable",
			disposition: "retry",
		});
		await disconnected.promise;
		await expect(rpc.request("inspect", {})).rejects.toMatchObject({ code: "codex_unavailable" });
	});
	test("a request that never completes times out as a retryable outage", async () => {
		const { path } = appServer();
		const rpc = await CodexRpc.connect(
			path,
			() => {},
			() => {},
			200,
		);
		cleanup.push(() => rpc.close());
		await expect(rpc.request("hang", {})).rejects.toMatchObject({
			code: "codex_unavailable",
			disposition: "retry",
			message: "Codex hang timed out.",
		});
	});
	test("a server that never answers initialize times out as a retryable outage", async () => {
		const { path } = appServer({ silent: true });
		await expect(
			CodexRpc.connect(
				path,
				() => {},
				() => {},
				200,
			),
		).rejects.toMatchObject({
			code: "codex_unavailable",
			disposition: "retry",
			message: "Codex initialize timed out.",
		});
	});
	test("a missing socket is a retryable outage", async () => {
		const directory = mkdtempSync(join(tmpdir(), "yello-codex-none-"));
		cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
		await expect(
			CodexRpc.connect(
				join(directory, "missing.sock"),
				() => {},
				() => {},
				1000,
			),
		).rejects.toMatchObject({ code: "codex_unavailable", disposition: "retry" });
	});
	test("forSocket builds an adapter that connects through the socket", async () => {
		const { path, received } = appServer();
		const adapter = CodexAdapter.forSocket(THREAD, path);
		cleanup.push(() => adapter.close());
		expect(await adapter.ready()).toBe(true);
		expect(received.map((message) => message.method)).toEqual([
			"initialize",
			"initialized",
			"thread/list",
			"thread/resume",
			"thread/read",
		]);
		expect(adapter.connectionGeneration).toBeDefined();
		await adapter.close();
		expect(adapter.connectionGeneration).toBeUndefined();
	});
});
