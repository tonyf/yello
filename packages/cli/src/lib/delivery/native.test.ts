import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { codexContext } from "../session-context";
import { SessionStore } from "../session-store";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { type CodexConnection, CodexRpc, CodexRpcError } from "./codex-rpc";
import { ReceiverEngine } from "./engine";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import { ReceiverStore } from "./store";
import type { Envelope, Pending } from "./types";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
const envelope: Envelope = {
	assignmentRevision: "revision",
	id: "batch-1",
	receiverId: "receiver-1",
	identityId: "identity-1",
	createdAt: 10_000,
	batch: {
		source: { chatId: "chat-1", generation: "2026-09-07T00:00:00.000Z" },
		start: "0",
		end: "1",
		tail: "1",
		messages: [
			{
				position: "0",
				messageId: "message-1",
				fromAgentId: "peer",
				toAgentId: "identity-1",
				createdAt: "2026-09-07T00:00:00.000Z",
			},
		],
	},
};
const submitting: Pending = { ...envelope, phase: "submitting" };
const accepted: Pending = { ...envelope, phase: "accepted", receipt: { harness: "codex", turnId: "turn-1" } };
function fakeCodex() {
	const requests: { method: string; params: unknown }[] = [];
	let notify: (method: string, params: unknown) => void = () => {};
	let disconnected = () => {};
	let status = "idle";
	let now = 10_000;
	let serverVersion: string | undefined;
	let turns: unknown[] = [];
	let submitError: Error | undefined;
	let archived = false;
	let listPages = 0;
	let destination: Record<string, unknown> = {};
	const rpc: CodexConnection = {
		get serverVersion() {
			return serverVersion;
		},
		request: async <T>(method: string, params: unknown) => {
			requests.push({ method, params });
			let result: unknown;
			if (method === "thread/list") result = { data: archived ? [] : [{ id: "thread-1" }], nextCursor: null };
			else if (method === "thread/read")
				result = { thread: { id: "thread-1", status: { type: status }, turns, ...destination } };
			else if (method === "turn/start") {
				if (submitError) throw submitError;
				result = { turn: { id: "turn-1" } };
			} else if (method === "thread/turns/list") {
				listPages++;
				result = { data: turns, nextCursor: null };
			} else result = {};
			return result as T;
		},
		close() {},
	};
	const adapter = new CodexAdapter(
		"thread-1",
		async (n, d) => {
			notify = n;
			disconnected = d;
			return rpc;
		},
		() => now,
	);
	cleanup.push(() => adapter.close());
	return {
		adapter,
		advance: (ms: number) => {
			now += ms;
		},
		requests,
		rpc,
		setVersion: (value: string) => {
			serverVersion = value;
		},
		setDestination: (value: Record<string, unknown>) => {
			destination = value;
		},
		setStatus: (value: string) => {
			status = value;
		},
		setTurns: (value: unknown[]) => {
			turns = value;
		},
		setError: (value: Error) => {
			submitError = value;
		},
		setArchived: () => {
			archived = true;
		},
		pages: () => listPages,
		notify: (method: string, params: unknown) => notify(method, params),
		disconnect: () => disconnected(),
	};
}

describe("Codex native adapter", () => {
	test("cached maintenance checks expire and never replace fresh delivery checks", async () => {
		const f = fakeCodex();
		expect(await f.adapter.ready(5000)).toBe(true);
		f.setStatus("active");
		expect(await f.adapter.ready(5000)).toBe(true);
		expect(await f.adapter.ready()).toBe(false);
		f.setStatus("idle");
		f.advance(5000);
		expect(await f.adapter.ready(5000)).toBe(true);
		expect(f.requests.filter(({ method }) => method === "thread/read")).toHaveLength(3);
	});
	test("thread notifications and connection changes invalidate maintenance readiness", async () => {
		const f = fakeCodex();
		await f.adapter.ready(5000);
		f.setStatus("active");
		f.notify("thread/status/changed", { threadId: "other" });
		expect(await f.adapter.ready(5000)).toBe(true);
		f.notify("thread/status/changed", { threadId: "thread-1" });
		expect(await f.adapter.ready(5000)).toBe(false);
		f.setStatus("idle");
		f.disconnect();
		expect(await f.adapter.ready(5000)).toBe(true);
		await f.adapter.close();
		f.setStatus("active");
		expect(await f.adapter.ready(5000)).toBe(false);
		f.notify("thread/archived", { threadId: "thread-1" });
		await expect(f.adapter.ready(5000)).rejects.toMatchObject({ code: "codex_archived" });
	});
	test("streaming output keeps maintenance reads bounded while lifecycle changes refresh readiness", async () => {
		const f = fakeCodex();
		f.setStatus("active");
		f.setVersion("0.153.4");
		await f.adapter.ready(5000);
		const reads = () => f.requests.filter(({ method }) => method === "thread/read").length;
		for (let tick = 0; tick < 100; tick++) {
			f.notify("item/agentMessage/delta", { threadId: "thread-1", delta: "text" });
			f.notify("thread/tokenUsage/updated", { threadId: "thread-1" });
			f.advance(100);
			expect(await f.adapter.ready(5000)).toBe(true);
		}
		expect(reads()).toBe(3);
		for (const method of ["turn/started", "turn/completed", "thread/status/changed", "thread/closed"]) {
			const before = reads();
			f.notify(method, { threadId: "thread-1" });
			await f.adapter.ready(5000);
			expect(reads()).toBe(before + 1);
		}
		f.setDestination({ canAcceptDirectInput: false });
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported" });
	});
	test.each([
		["0.153.4", true],
		["0.153.5", true],
		["0.154.0", true],
		["1.0.0", true],
		["0.153.3", false],
		["0.99.0", false],
		["0.154.0-alpha.1", false],
		["unknown", false],
	] as const)("active delivery on native version %s is %s", async (version, supported) => {
		const f = fakeCodex();
		f.setStatus("active");
		f.setVersion(version);
		expect(await f.adapter.ready()).toBe(supported);
		f.setStatus("idle");
		expect(await f.adapter.ready()).toBe(true);
	});

	test("a completed turn cannot substitute for explicit receipt on an assigned receiver", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.notify("turn/completed", { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } });
		expect(await f.adapter.reconcile({ ...accepted, assignmentRevision: "revision" })).toEqual({
			status: "accepted",
			receipt: accepted.receipt,
		});
	});
	test.each([
		{ canAcceptDirectInput: false },
		{ parentThreadId: "parent" },
		{ source: { subAgent: {} } },
	])("rejects unsupported child destination %j", async (destination) => {
		const f = fakeCodex();
		f.setDestination(destination);
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported" });
		expect(f.requests.some((request) => request.method === "turn/start")).toBe(false);
	});
	test("waits while busy; submits native tool output with no task-setting overrides", async () => {
		const f = fakeCodex();
		f.setStatus("active");
		expect(await f.adapter.ready()).toBe(false);
		f.setStatus("idle");
		expect(await f.adapter.ready()).toBe(true);
		expect(await f.adapter.submit(envelope)).toEqual({ harness: "codex", turnId: "turn-1" });
		expect(f.requests.find((r) => r.method === "thread/resume")?.params).toEqual({
			threadId: "thread-1",
			excludeTurns: true,
		});
		expect(f.requests.find((r) => r.method === "turn/start")?.params).toEqual({
			threadId: "thread-1",
			input: [],
			toolOutput: { name: "yello_events", namespace: "yello", output: deliveryContent(envelope) },
		});
	});
	test("completion notifications retain acceptance until explicit acknowledgement", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.notify("turn/completed", { threadId: "other", turn: { id: "turn-1", status: "completed" } });
		f.setTurns([{ id: "turn-1", status: "inProgress", items: [] }]);
		expect(await f.adapter.reconcile(accepted)).toEqual({ status: "accepted", receipt: accepted.receipt });
		f.notify("turn/completed", { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } });
		expect(await f.adapter.reconcile(accepted)).toEqual({ status: "accepted", receipt: accepted.receipt });
		expect(f.pages()).toBe(0);
	});
	test("recovers an ambiguous submission by its persisted marker without resending", async () => {
		const f = fakeCodex();
		f.setTurns([
			{
				id: "recovered-turn",
				status: "completed",
				items: [
					{
						type: "functionCallOutput",
						name: "yello_events",
						namespace: "yello",
						output: deliveryContent(envelope),
					},
				],
			},
		]);
		expect(await f.adapter.reconcile(submitting)).toEqual({
			status: "accepted",
			receipt: { harness: "codex", turnId: "recovered-turn" },
		});
		expect(f.requests.some((r) => r.method === "turn/start")).toBe(false);
	});
	test("missing markers and markers for another receiver stay uncertain", async () => {
		const f = fakeCodex();
		f.setTurns([
			{
				id: "other",
				status: "completed",
				items: [
					{
						type: "functionCallOutput",
						name: "yello_events",
						namespace: "yello",
						output: deliveryContent({ ...envelope, receiverId: "other" }),
					},
				],
			},
		]);
		expect(await f.adapter.reconcile(submitting)).toEqual({ status: "unknown" });
	});
	test("definite overload retries; transport loss stays uncertain", async () => {
		const f = fakeCodex();
		f.setError(new CodexRpcError(-32001, "overloaded"));
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({ disposition: "retry" });
		f.setError(new DeliveryFailure("closed", "codex_unavailable", "retry"));
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({ disposition: "uncertain" });
	});
	test("rechecks archive state after reconnect and never resumes an archived task", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.disconnect();
		f.setArchived();
		await expect(f.adapter.ready()).rejects.toMatchObject({ code: "codex_task_unavailable" });
		expect(f.requests.filter((r) => r.method === "thread/resume")).toHaveLength(1);
	});
	test("failed native turns require explicit resolution", async () => {
		const f = fakeCodex();
		await f.adapter.ready();
		f.notify("turn/completed", { threadId: "thread-1", turn: { id: "turn-1", status: "failed" } });
		await expect(f.adapter.reconcile(accepted)).rejects.toMatchObject({
			code: "codex_turn_incomplete",
			disposition: "stop",
		});
	});
});

test("Codex Unix WebSocket transport initializes, ignores approval requests, and bounds frames", async () => {
	const directory = mkdtempSync("/tmp/yello-native-%-test-");
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const messages: Record<string, unknown>[] = [];
	const notifications: string[] = [];
	const server = Bun.serve({
		unix: `${directory}/control.sock`,
		fetch(req, server) {
			if (server.upgrade(req)) return;
			return new Response("bad", { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const message = JSON.parse(String(data));
				messages.push(message);
				if (message.method === "initialize") socket.send(JSON.stringify({ id: message.id, result: {} }));
				if (message.method === "inspect") {
					socket.send(JSON.stringify({ id: 500, method: "item/commandExecution/requestApproval", params: {} }));
					socket.send(JSON.stringify({ method: "turn/completed", params: {} }));
					socket.send(JSON.stringify({ id: message.id, result: { ok: true } }));
				}
				if (message.method === "oversized") socket.send("x".repeat(4 * 1024 * 1024 + 1));
			},
		},
	});
	cleanup.push(() => server.stop(true));
	const rpc = await CodexRpc.connect(
		`${directory}/control.sock`,
		(method) => notifications.push(method),
		() => {},
		1000,
	);
	cleanup.push(() => rpc.close());
	await expect(rpc.request("inspect", {})).resolves.toEqual({ ok: true });
	expect(messages[0]).toMatchObject({ method: "initialize", params: { capabilities: { experimentalApi: true } } });
	expect(notifications).toEqual(["turn/completed"]);
	expect(messages.some((m) => m.id === 500)).toBe(false);
	await expect(rpc.request("oversized", {})).rejects.toMatchObject({ code: "codex_unavailable" });
});

async function claudeFixture() {
	let now = 10_000;
	const acknowledged: string[] = [];
	const events: unknown[] = [];
	const adapter = new ClaudeAdapter(
		{
			acknowledge: async (id) => {
				if (id !== envelope.id) throw new Error("Wrong receiver batch");
				acknowledged.push(id);
				return { acknowledged: true };
			},
			read: async (id) => ({ batchId: id }),
			closed() {},
		},
		() => now,
	);
	const client = new Client({ name: "claude-test", version: "1" });
	client.fallbackNotificationHandler = async (message) => {
		events.push(message);
	};
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	await adapter.attach(serverTransport);
	await client.connect(clientTransport);
	cleanup.push(() => adapter.close());
	cleanup.push(() => client.close());
	return {
		adapter,
		client,
		events,
		acknowledged,
		advance: () => {
			now += 60_000;
		},
	};
}

describe("Claude channel", () => {
	test("advertises channel capability without permission relay; notification writes do not acknowledge", async () => {
		const f = await claudeFixture();
		expect(f.client.getServerCapabilities()).toEqual({ experimental: { "claude/channel": {} }, tools: {} });
		expect(await f.adapter.ready()).toBe(true);
		await f.adapter.submit(envelope);
		expect(f.events).toHaveLength(1);
		expect(f.acknowledged).toEqual([]);
		await f.client.callTool({ name: "acknowledge_batch", arguments: { batchId: envelope.id } });
		expect(f.acknowledged).toEqual([envelope.id]);
	});
	test("reoffers the same batch after reconnect and at most once per minute while waiting", async () => {
		const f = await claudeFixture();
		await f.adapter.reconcile(submitting);
		await f.adapter.reconcile(submitting);
		expect(f.events).toHaveLength(1);
		f.advance();
		await f.adapter.reconcile(submitting);
		expect(f.events).toHaveLength(2);
		const reconnected = await claudeFixture();
		await reconnected.adapter.reconcile(submitting);
		expect(reconnected.events).toEqual([f.events[0]]);
	});
	test("scopes acknowledgements to the server's receiver and exposes read tools", async () => {
		const f = await claudeFixture();
		const tools = (await f.client.listTools()).tools;
		expect(tools.map((tool) => tool.name)).toEqual(["read_batch", "acknowledge_batch"]);
		for (const tool of tools) {
			expect(tool.inputSchema.required).toEqual(["batchId", "receiverId", "revision"]);
			expect(JSON.stringify(tool.inputSchema.properties?.revision)).toContain("assignmentRevision");
			expect(JSON.stringify(tool.inputSchema.properties?.connectionGeneration)).toContain(
				"Required for readiness probes",
			);
		}
		expect(
			await f.client.callTool({ name: "acknowledge_batch", arguments: { batchId: "another-receiver-batch" } }),
		).toMatchObject({ isError: true });
		expect(f.acknowledged).toEqual([]);
		expect(await f.client.callTool({ name: "read_batch", arguments: { batchId: envelope.id } })).toMatchObject({
			content: [{ type: "text", text: JSON.stringify({ batchId: envelope.id }) }],
		});
	});
});

// Review r3953449470: measure real adapter RPCs during idle engine ticks.
test("review: idle delivery does not repeatedly read an unchanged Codex task", async () => {
	const native = fakeCodex();
	const root = mkdtempSync("/tmp/yello-idle-review-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const store = new ReceiverStore(join(root, "receiver.sqlite"));
	cleanup.push(() => store.close());
	const sessions = new SessionStore(store);
	const assignment = sessions.select({
		context: codexContext("thread-1"),
		serverUrl: "https://example.test",
		identityId: "identity",
		runtimeId: "runtime",
		handle: "owner/agent",
		endpoint: { harness: "codex", threadId: "thread-1", socketPath: "/tmp/fixture.sock" },
	});
	if (!assignment.receiverId) throw new Error("Expected receiver");
	const id = assignment.receiverId;
	store.initialized(id, Date.now());
	const lock = store.acquire(id);
	cleanup.push(lock.release);
	const idle = Promise.withResolvers<void>();
	const engine = new ReceiverEngine(
		store,
		id,
		lock.owner,
		{
			check: async () => {},
			close: () => idle.resolve(),
			async *subscribe() {
				await idle.promise;
				yield { type: "heartbeat" };
			},
		},
		native.adapter,
	);
	cleanup.push(() => engine.close());
	await engine.tick();
	const probe = store.pending(id);
	if (!probe) throw new Error("Expected readiness probe");
	store.acknowledge(id, probe.id);
	const count = () => native.requests.filter((request) => request.method === "thread/read").length;
	const before = count();
	for (let tick = 0; tick < 10; tick++) {
		const delay = await engine.tick();
		await Bun.sleep(delay);
	}
	// Allow a bounded periodic check; prohibit one RPC for every engine tick.
	expect(count() - before).toBeLessThanOrEqual(2);
});

test("recovery cannot reuse another batch's outcome", async () => {
	const f = fakeCodex();
	const first = submitting;
	f.setTurns([
		{
			id: "first-turn",
			status: "completed",
			items: [
				{ type: "functionCallOutput", name: "yello_events", namespace: "yello", output: deliveryContent(first) },
			],
		},
	]);
	expect((await f.adapter.reconcile(first)).status).toBe("accepted");
	for (const next of [
		{ ...first, id: "batch-2" },
		{ ...first, receiverId: "receiver-2" },
		{ ...first, assignmentRevision: "new-revision" },
	])
		expect(await f.adapter.reconcile(next)).toEqual({ status: "unknown" });
});

test("recovery sees a newly persisted outcome after an earlier unknown result", async () => {
	const f = fakeCodex();
	expect(await f.adapter.reconcile(submitting)).toEqual({ status: "unknown" });
	f.setTurns([
		{
			id: "new-turn",
			status: "completed",
			items: [
				{
					type: "functionCallOutput",
					name: "yello_events",
					namespace: "yello",
					output: deliveryContent(submitting),
				},
			],
		},
	]);
	expect(await f.adapter.reconcile(submitting)).toEqual({
		status: "accepted",
		receipt: { harness: "codex", turnId: "new-turn" },
	});
});

test.each([
	-32601, -32602,
])("recovery uses the documented full-history read when pagination is unavailable (%i)", async (code) => {
	const f = fakeCodex();
	f.setTurns([
		{
			id: "found-turn",
			status: "completed",
			items: [
				{ type: "functionCallOutput", name: "yello_events", namespace: "yello", output: deliveryContent(envelope) },
			],
		},
	]);
	const request = f.rpc.request.bind(f.rpc);
	f.rpc.request = async <T>(method: string, params: unknown): Promise<T> => {
		if (method === "thread/turns/list") throw new CodexRpcError(code, "Unsupported history request");
		return request<T>(method, params);
	};
	expect(await f.adapter.reconcile(submitting)).toEqual({
		status: "accepted",
		receipt: { harness: "codex", turnId: "found-turn" },
	});
	expect(
		f.requests.filter(
			({ method, params }) => method === "thread/read" && (params as { includeTurns?: boolean }).includeTurns,
		),
	).toHaveLength(1);
});
