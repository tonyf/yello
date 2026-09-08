import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createNativeFixture } from "../../e2e/native-fixture";
import { CodexAdapter } from "./delivery/codex";
import { ReceiverEngine } from "./delivery/engine";
import { DeliveryFailure } from "./delivery/errors";
import { serveReceiver } from "./delivery/runtime";
import type { DeliveryClient, NativeAdapter } from "./delivery/types";
import { codexContext } from "./session-context";
import { intendedEndpoint } from "./session-service";
import { SessionStore } from "./session-store";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
const entry = resolve(import.meta.dir, "../index.ts");
async function fixture(options?: Parameters<typeof createNativeFixture>[1]) {
	const root = mkdtempSync("/tmp/yello-session-process-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const f = await createNativeFixture(root, options);
	cleanup.push(f.close);
	const env = {
		...process.env,
		AI_AGENT: "test",
		YELLO_CONFIG_DIR: root,
		YELLO_SERVER_URL: f.serverUrl,
		YELLO_SENTRY_DSN: "",
		YELLO_AGENT_SESSION: "",
		YELLO_NATIVE_CONTEXT: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
	};
	async function run(args: string[], context: Record<string, string> = { CODEX_THREAD_ID: "native-task" }) {
		const child = Bun.spawn([process.execPath, entry, ...args], {
			cwd: root,
			env: { ...env, ...context },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		return { code, stdout, stderr, result: JSON.parse(stdout || stderr) };
	}
	return { ...f, env, run, sessions: new SessionStore(f.store) };
}
async function until(check: () => boolean) {
	const end = Date.now() + 8000;
	while (!check() && Date.now() < end) await Bun.sleep(25);
	expect(check()).toBe(true);
}

async function channel(f: Awaited<ReturnType<typeof fixture>>, sessionId: string) {
	const context = { CLAUDE_CODE_SESSION_ID: sessionId, YELLO_NATIVE_CONTEXT: `claude:${sessionId}:main` };
	const selected = await f.run(["agent", "use", f.profiles[0].handle], context);
	expect(selected.code, selected.stderr).toBe(0);
	const client = new Client({ name: `native-${sessionId}`, version: "fixture" });
	const events: Record<string, unknown>[] = [];
	client.fallbackNotificationHandler = async (event) => {
		if (event.method === "notifications/claude/channel") events.push(JSON.parse(String(event.params?.content)));
	};
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [entry, "hook", "channel"],
			cwd: f.root,
			env: { ...f.env, ...context },
			stderr: "pipe",
		}),
	);
	cleanup.push(() => client.close());
	const ack = (event: Record<string, unknown>) =>
		client.callTool({
			name: "acknowledge_batch",
			arguments: {
				batchId: event.batchId,
				receiverId: event.receiverId,
				revision: event.assignmentRevision,
				...(event.connectionGeneration ? { connectionGeneration: event.connectionGeneration } : {}),
			},
		});
	await until(() => events.length === 1);
	expect(await ack(events[0])).not.toHaveProperty("isError", true);
	return { context, events, ack, id: selected.result.data.delivery.receiverId as string };
}

test("independent session channels fan out the same identity and resume their own checkpoints", async () => {
	const f = await fixture();
	const one = await channel(f, "one");
	const two = await channel(f, "two");
	expect(one.id).not.toBe(two.id);
	f.message();
	await until(() => one.events.length === 2 && two.events.length === 2);
	expect(await one.ack(one.events[1])).not.toHaveProperty("isError", true);
	expect(f.store.pending(two.id)?.id).toBe(String(two.events[1].batchId));
	expect(await two.ack(two.events[1])).not.toHaveProperty("isError", true);
	await f.run(["delivery", "disable", "--receiver", two.id], two.context);
	await until(() => !f.store.worker(two.id)?.running);
	f.message(0, "after pause");
	await until(() => one.events.length === 3);
	expect(await one.ack(one.events[2])).not.toHaveProperty("isError", true);
	expect(f.store.checkpoints(two.id)[0]?.position).toBe("1");
	expect((await f.run(["delivery", "resume", "--receiver", two.id], two.context)).code).toBe(0);
	await until(() => two.events.length === 3);
	expect(two.events[2].type).toBe("yello.probe");
	expect(await two.ack(two.events[2])).not.toHaveProperty("isError", true);
	await until(() => two.events.length === 4);
	expect(await two.ack(two.events[3])).not.toHaveProperty("isError", true);
	expect(f.store.checkpoints(two.id)[0]?.position).toBe("2");
});

test("concurrent CLI selections leave one durable assignment used by later commands", async () => {
	const f = await fixture();
	const results = await Promise.all(
		f.profiles.map((profile) => f.run(["agent", "use", profile.handle, "--receive", "manual"])),
	);
	expect(results.some((result) => result.code === 0)).toBe(true);
	const assignment = f.sessions.get("codex:native-task", f.serverUrl);
	if (!assignment) throw new Error("Expected selected identity");
	expect((await f.run(["whoami", "--agent"])).stdout).toContain(assignment.identityId);
	expect((await f.run(["agent", "status"])).result.data.identity.revision).toBe(assignment.revision);
});

test("worker startup uses the runtime and endpoint selected immediately before lock acquisition", async () => {
	const f = await fixture();
	const originalRuntime = f.profiles[0].agentAuthId;
	const replacementRuntime = crypto.randomUUID();
	const connection = await f.storage.getAgentConnection(originalRuntime);
	if (!connection) throw new Error("Missing credentials");
	await f.storage.setAgentConnection(replacementRuntime, { ...connection, agentId: replacementRuntime });
	f.profiles[0].agentAuthId = replacementRuntime;
	const selection = {
		context: codexContext("native-task"),
		serverUrl: f.serverUrl,
		identityId: f.profiles[0].id,
		runtimeId: originalRuntime,
		handle: f.profiles[0].handle,
		endpoint: { harness: "codex" as const, threadId: "native-task", socketPath: join(f.root, "old.sock") },
	};
	const first = f.sessions.select(selection);
	if (!first.receiverId) throw new Error("Expected receiver");
	const id = first.receiverId;
	const socketPath = join(f.root, "new.sock");
	const acquire = f.store.acquire.bind(f.store);
	const acquisition = spyOn(f.store, "acquire").mockImplementation((receiverId) => {
		f.sessions.select({
			...selection,
			runtimeId: replacementRuntime,
			endpoint: { ...selection.endpoint, socketPath },
		});
		return acquire(receiverId);
	});
	const native = spyOn(CodexAdapter, "forSocket");
	const ready = spyOn(CodexAdapter.prototype, "ready").mockImplementation(async () => {
		f.store.disable(id);
		return false;
	});
	const config = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = f.root;
	try {
		await serveReceiver(f.store, id);
		expect(native).toHaveBeenCalledWith("native-task", socketPath);
		expect(
			f.requests.filter((request) => request.path === "/api/delivery/stream").map((request) => request.runtimeId),
		).toEqual([replacementRuntime, replacementRuntime]);
		expect(f.store.worker(id)).toBeNull();
	} finally {
		acquisition.mockRestore();
		native.mockRestore();
		ready.mockRestore();
		if (config === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = config;
	}
});

test.each([
	503, 403,
])("Codex initial discovery status %s retries only temporary failures without another command", async (status) => {
	let unavailable = true;
	const f = await fixture({ deliveryStatus: () => (unavailable ? status : 200) });
	const socketPath = join(f.root, "retry.sock");
	const submitted: string[] = [];
	const server = Bun.serve({
		unix: socketPath,
		fetch(request, server) {
			if (server.upgrade(request)) return;
			return new Response("WebSocket required", { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const request = JSON.parse(String(data));
				if (request.id === undefined) return;
				let result: unknown = {};
				if (request.method === "thread/read") result = { thread: { id: "native-task", status: { type: "idle" } } };
				if (request.method === "thread/list") result = { data: [{ id: "native-task" }], nextCursor: null };
				if (request.method === "turn/start") {
					submitted.push(JSON.stringify(request.params));
					result = { turn: { id: "turn" } };
				}
				if (request.method === "thread/turns/list")
					result = { data: [{ id: "turn", status: "inProgress", items: [] }], nextCursor: null };
				socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
			},
		},
	});
	cleanup.push(() => server.stop(true));
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", socketPath]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = f.sessions.get("codex:native-task", f.serverUrl)?.receiverId;
	if (!id) throw new Error("Expected receiver");
	cleanup.push(async () => {
		f.store.disable(id);
		await until(() => !f.store.worker(id)?.running);
	});
	expect(f.store.get(id).initialDone).toBe(false);
	if (status === 403) {
		expect(f.store.worker(id)?.running).not.toBe(true);
		expect(f.store.get(id).status.state).toBe("needs_attention");
		return;
	}
	expect(f.store.worker(id)?.running).toBe(true);
	await until(() => f.store.get(id).status.state === "retrying");
	unavailable = false;
	await until(() => f.store.get(id).initialDone && submitted.length === 1);
	const probe = f.store.pending(id);
	if (!probe || probe.kind !== "probe") throw new Error("Expected readiness probe");
	f.store.acknowledge(id, probe.id);
	const incoming = f.message();
	await until(() => submitted.length === 2);
	expect(submitted[1]).toContain(incoming.id);
	expect(f.store.checkpoints(id)[0].position).toBe("0");
});

test("socket paths are canonical and unsupported Codex child preflight leaves the previous identity selected", async () => {
	const f = await fixture();
	const socket = join(f.root, "native.sock");
	const server = Bun.serve({
		unix: socket,
		fetch(request, server) {
			if (server.upgrade(request)) return;
			return new Response("WebSocket required", { status: 400 });
		},
		websocket: {
			message(ws, data) {
				const request = JSON.parse(String(data));
				if (request.id !== undefined)
					ws.send(
						JSON.stringify({
							id: request.id,
							result:
								request.method === "thread/read"
									? { thread: { id: "native-task", canAcceptDirectInput: false, parentThreadId: "parent" } }
									: {},
						}),
					);
			},
		},
	});
	cleanup.push(() => server.stop(true));
	const alias = join(f.root, "alias.sock");
	symlinkSync(socket, alias);
	expect(intendedEndpoint(codexContext("native-task"), alias)).toMatchObject({
		socketPath: join(realpathSync(f.root), "native.sock"),
	});
	expect((await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"])).code).toBe(0);
	const rejected = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "auto", "--socket", alias]);
	expect(rejected.result.error.code).toBe("delivery_unsupported");
	expect(f.sessions.get("codex:native-task", f.serverUrl)?.identityId).toBe(f.profiles[0].id);
	expect(f.store.list()).toEqual([]);
});

test("agent use commits identity when the native socket is absent and never falls back to a legacy mapping", async () => {
	const f = await fixture();
	f.storage.setSession("codex:native-task", f.profiles[1].agentAuthId, f.serverUrl);
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(selected.code, selected.stderr).toBe(0);
	expect(selected.result.data.identity).toMatchObject({ id: f.profiles[0].id, state: "active" });
	expect(selected.result.data.delivery).toMatchObject({
		preference: "auto",
		state: "needs_setup",
		code: "codex_unavailable",
	});
	const who = await f.run(["whoami", "--agent"]);
	expect(who.code, who.stderr).toBe(0);
	expect(who.stdout).toContain(f.profiles[0].id);
	const id = selected.result.data.delivery.receiverId;
	await f.run(["delivery", "disable", "--receiver", id]);
	const repeat = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(repeat.result.data.delivery.preference).toBe("paused");
	expect(repeat.result.data.identity.revision).toBe(selected.result.data.identity.revision);
	const named = await f.run(["--as", f.profiles[1].handle, "whoami", "--agent"]);
	expect(named.stdout).toContain(f.profiles[1].id);
	expect(f.sessions.get("codex:native-task", f.serverUrl)?.identityId).toBe(f.profiles[0].id);
});

test("Claude children require explicit manual mode and cannot alter the parent receiver", async () => {
	const f = await fixture();
	const context = { CLAUDE_CODE_SESSION_ID: "main", YELLO_NATIVE_CONTEXT: "claude:main:agent:child" };
	const rejected = await f.run(["agent", "use", f.profiles[0].handle], context);
	expect(rejected.result.error.code).toBe("delivery_unsupported");
	expect(f.store.list()).toEqual([]);
	const manual = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"], context);
	expect(manual.code, manual.stderr).toBe(0);
	expect(manual.result.data.delivery).toMatchObject({ preference: "manual", receiverId: null });
});

test("old Claude session keys are not inherited by main or child contexts", async () => {
	const f = await fixture();
	f.storage.setSession("claude:main", f.profiles[0].agentAuthId, f.serverUrl);
	for (const key of ["claude:main:main", "claude:main:agent:child"]) {
		const result = await f.run(["whoami", "--agent"], { CLAUDE_CODE_SESSION_ID: "main", YELLO_NATIVE_CONTEXT: key });
		expect(result.code).not.toBe(0);
		expect(f.sessions.get(key, f.serverUrl)).toBeNull();
	}
});

test("registered Codex children reject automatic mode even while the native socket is unavailable", async () => {
	const f = await fixture();
	f.store.registerNativeChild("codex:native-task", "codex:parent");
	const result = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(result.result.error.code).toBe("delivery_unsupported");
	expect(f.sessions.get("codex:native-task", f.serverUrl)).toBeNull();
	expect((await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"])).code).toBe(0);
});

test("login and logout follow the SQL assignment while preserving stale session credentials for another identity", async () => {
	const f = await fixture();
	f.storage.setSession("codex:native-task", f.profiles[0].agentAuthId, f.serverUrl);
	const selected = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"]);
	expect(selected.code, selected.stderr).toBe(0);
	const login = await f.run(["login", "--agent"]);
	expect(login.code, login.stderr).toBe(0);
	expect(login.result.data).toMatchObject({ handle: f.profiles[1].handle, alreadyAuthorized: true });
	const logout = await f.run(["logout", "--agent"]);
	expect(logout.code, logout.stderr).toBe(0);
	expect(logout.result.data).toMatchObject({
		handle: f.profiles[1].handle,
		loggedOut: true,
		remoteRevocation: { status: "confirmed" },
	});
	expect(f.revoked.has(f.profiles[1].agentAuthId)).toBe(true);
	expect(f.revoked.has(f.profiles[0].agentAuthId)).toBe(false);
	expect(await f.storage.getAgentConnection(f.profiles[0].agentAuthId)).not.toBeNull();
	expect(f.sessions.get("codex:native-task", f.serverUrl)?.identityId).toBe(f.profiles[1].id);
	const who = await f.run(["whoami", "--agent"]);
	expect(who.code).not.toBe(0);
	expect(who.stdout).not.toContain(f.profiles[0].id);
	expect(who.result.error.code).toBe("not_authenticated");
	const again = await f.run(["logout", "--agent"]);
	expect(again.code, again.stderr).toBe(0);
	expect(again.result.data).toEqual({ identity: "agent", loggedOut: false, reason: "not_authenticated" });
	expect(f.sessions.get("codex:native-task", f.serverUrl)?.identityId).toBe(f.profiles[1].id);
	expect(f.revoked.has(f.profiles[0].agentAuthId)).toBe(false);
});

test("the session-owned MCP channel verifies receipt, switches identities without reconnecting, and fences clear", async () => {
	const f = await fixture();
	const context = { CLAUDE_CODE_SESSION_ID: "main", YELLO_NATIVE_CONTEXT: "claude:main:main" };
	const selected = await f.run(["agent", "use", f.profiles[0].handle], context);
	expect(selected.code, selected.stderr).toBe(0);
	const client = new Client({ name: "native-claude", version: "fixture" });
	const events: Record<string, unknown>[] = [];
	client.fallbackNotificationHandler = async (event) => {
		if (event.method === "notifications/claude/channel") events.push(JSON.parse(String(event.params?.content)));
	};
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [entry, "hook", "channel"],
			cwd: f.root,
			env: { ...f.env, ...context },
			stderr: "pipe",
		}),
	);
	cleanup.push(() => client.close());
	await until(() => events.length === 1);
	const acknowledge = (event: Record<string, unknown>) =>
		client.callTool({
			name: "acknowledge_batch",
			arguments: {
				batchId: event.batchId,
				receiverId: event.receiverId,
				revision: event.assignmentRevision,
				...(event.connectionGeneration ? { connectionGeneration: event.connectionGeneration } : {}),
			},
		});
	const first = events[0];
	expect((await f.run(["agent", "status"], context)).result.data.delivery.state).toBe("verifying");
	expect(await acknowledge(first)).not.toHaveProperty("isError", true);
	expect((await f.run(["agent", "status"], context)).result.data.delivery.state).toBe("ready");
	f.message();
	await until(() => events.length === 2);
	const blocked = await f.run(["agent", "use", f.profiles[1].handle], context);
	expect(blocked.result.error.code).toBe("identity_switch_pending");
	expect(await acknowledge(events[1])).not.toHaveProperty("isError", true);
	const switched = await f.run(["agent", "use", f.profiles[1].handle], context);
	expect(switched.code, switched.stderr).toBe(0);
	await until(() => events.length === 3);
	expect(events[2].identityId).toBe(f.profiles[1].id);
	expect(events[2].connectionGeneration).toBe(first.connectionGeneration);
	expect(await acknowledge(first)).toHaveProperty("isError", true);
	expect(await acknowledge(events[2])).not.toHaveProperty("isError", true);
	f.store.registerNativeContext("claude:new:main", 999, "claude:main:main");
	await until(() => f.store.worker(String(events[2].receiverId)) === null);
	expect(await acknowledge(events[2])).toHaveProperty("isError", true);
});

test("CLI initialization and an attaching worker preserve one baseline and deliver the next message", async () => {
	const sources = Promise.withResolvers<void>();
	const f = await fixture({ beforeDeliverySources: () => sources.promise });
	f.message(0, "history before selection");
	const context = { CLAUDE_CODE_SESSION_ID: "initializing", YELLO_NATIVE_CONTEXT: "claude:initializing:main" };
	const selecting = f.run(["agent", "use", f.profiles[0].handle], context);
	cleanup.push(async () => {
		sources.resolve();
		await selecting;
	});
	await until(() => f.store.list().some((state) => state.scanAt > 0));
	const assignment = f.sessions.get(context.YELLO_NATIVE_CONTEXT, f.serverUrl);
	if (!assignment?.receiverId) throw new Error("Expected selected receiver");
	const id = assignment.receiverId;
	let lock: ReturnType<typeof f.store.acquire> | undefined;
	try {
		lock = f.store.acquire(id);
	} catch (error) {
		// An ownership fence makes the attaching worker wait for the initializer.
		if (!(error instanceof Error) || !("code" in error) || error.code !== "receiver_locked") throw error;
	}
	const received: string[] = [];
	const client: DeliveryClient = {
		check: async () => {},
		close: () => {},
		async *subscribe(request) {
			const chat = f.chats[0];
			const source = { chatId: chat.chatId, generation: chat.generation };
			const start = request.checkpoints[0]?.position ?? (request.start === "tail" ? "1" : "0");
			yield { type: "hello", identityId: assignment.identityId, runtimeId: assignment.runtimeId };
			yield { type: "source", source: { ...source, position: start } };
			yield { type: "initialized" };
			yield {
				type: "batch",
				batch: {
					source,
					start,
					end: "2",
					tail: "2",
					messages: ["history", "new-message"].slice(Number(start)).map((messageId, index) => ({
						position: String(Number(start) + index),
						messageId,
						fromAgentId: f.profiles[1].id,
						toAgentId: assignment.identityId,
						createdAt: chat.generation,
					})),
				},
			};
			while (true) yield { type: "heartbeat" };
		},
	};
	const adapter: NativeAdapter = {
		connectionGeneration: "regression-connection",
		ready: async () => true,
		submit: async (pending) => {
			if (pending.kind !== "probe") received.push(...pending.batch.messages.map((message) => message.messageId));
			return { harness: "claude", notificationId: pending.id };
		},
		reconcile: async (pending) => {
			f.store.acknowledge(id, pending.id);
			return { status: "unknown" };
		},
		close: async () => {},
	};
	let engine: ReceiverEngine | undefined;
	try {
		if (lock) {
			engine = new ReceiverEngine(f.store, id, lock.owner, client, adapter);
			await engine.tick(); // Worker starts resume while the CLI's tail baseline is withheld.
		}
		sources.resolve();
		const selected = await selecting;
		expect(selected.code, selected.stderr).toBe(0);
		expect(f.store.checkpoints(id)[0]?.position).toBe("1");
		lock ??= f.store.acquire(id);
		engine ??= new ReceiverEngine(f.store, id, lock.owner, client, adapter);
		for (let tick = 0; tick < 20 && f.store.get(id).enabled && !received.length; tick++) await engine.tick();
		expect(f.store.get(id).enabled).toBe(true);
		expect(received).toEqual(["new-message"]);
	} finally {
		sources.resolve();
		engine?.close();
		lock?.release();
		await selecting;
	}
});

test("agent use rejects stale success when a competing selection leaves the assignment switching", async () => {
	const sources = Promise.withResolvers<void>();
	const f = await fixture({ beforeDeliverySources: () => sources.promise });
	const context = { CLAUDE_CODE_SESSION_ID: "switch-race", YELLO_NATIVE_CONTEXT: "claude:switch-race:main" };
	const first = f.run(["agent", "use", f.profiles[0].handle], context);
	cleanup.push(async () => {
		sources.resolve();
		await first;
	});
	await until(() => f.store.list().some((state) => state.scanAt > 0));
	const second = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"], context);
	expect(second.result.error.code).toBe("identity_switch_pending");
	expect(f.sessions.get(context.YELLO_NATIVE_CONTEXT, f.serverUrl)?.state).toBe("switching");
	sources.resolve();
	const result = await first;
	expect(result.code).not.toBe(0);
	expect(result.result.error.code).toBe("identity_switch_pending");
	const retried = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"], context);
	expect(retried.code, retried.stderr).toBe(0);
	expect(retried.result.data.identity.id).toBe(f.profiles[1].id);
});

test("agent use returns the durable receive preference after a concurrent pause", async () => {
	const sources = Promise.withResolvers<void>();
	const f = await fixture({ beforeDeliverySources: () => sources.promise });
	const context = { CLAUDE_CODE_SESSION_ID: "pause-race", YELLO_NATIVE_CONTEXT: "claude:pause-race:main" };
	const first = f.run(["agent", "use", f.profiles[0].handle], context);
	cleanup.push(async () => {
		sources.resolve();
		await first;
	});
	await until(() => f.store.list().some((state) => state.scanAt > 0));
	const assignment = f.sessions.get(context.YELLO_NATIVE_CONTEXT, f.serverUrl);
	if (!assignment?.receiverId) throw new Error("Expected assigned receiver");
	expect((await f.run(["delivery", "disable", "--receiver", assignment.receiverId], context)).code).toBe(0);
	sources.resolve();
	const result = await first;
	expect(result.code, result.stderr).toBe(0);
	expect(result.result.data.delivery.preference).toBe("paused");
	expect(result.result.data.delivery.state).toBe("offline");
});

test("CLI offline probe resolution clears the event and allows identity switching", async () => {
	const f = await fixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	f.store.connected(id, "disconnected-probe", Date.now());
	f.store.ensureProbe(id);
	const probe = f.store.pending(id);
	if (!probe) throw new Error("Expected readiness probe");
	f.store.transition(id, probe.id, "accepted", { harness: "codex", turnId: "fixture-turn" });
	const checkpoints = f.store.checkpoints(id);
	expect((await f.run(["delivery", "disable", "--receiver", id])).code).toBe(0);
	const resolved = await f.run(["delivery", "resolve", "--receiver", id, "--batch", probe.id, "--action", "received"]);
	expect(resolved.code, resolved.stderr).toBe(0);
	expect(f.store.pending(id)).toBeNull();
	expect(f.store.checkpoints(id)).toEqual(checkpoints);
	expect(f.store.connection(id)?.verifiedAt).toBeUndefined();
	const switched = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"]);
	expect(switched.code, switched.stderr).toBe(0);
	expect(switched.result.data.identity.id).toBe(f.profiles[1].id);
});

// Review r3953355391: valid live activity must keep status fresh between reconnects.
test("review: a validated heartbeat keeps a verified receiver ready after its initial scan ages out", async () => {
	const f = await fixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	const owner = f.store.acquire(id);
	cleanup.push(owner.release);
	f.store.initialized(id, Date.now() - 90_000);
	f.store.connected(id, "live", Date.now());
	f.store.ensureProbe(id);
	const probe = f.store.pending(id);
	if (!probe) throw new Error("Expected readiness probe");
	f.store.transition(id, probe.id, "submitting");
	f.store.acknowledge(id, probe.id);
	expect(f.store.recordStreamEvent(id, owner.owner, { type: "heartbeat" }, Date.now())).toBe(true);
	const status = await f.run(["agent", "status"]);
	expect(status.result.data.delivery.state).toBe("ready");
});

// Review r3953777043: native receipt proof survives a transport retry, but stream readiness does not.
test.each(["delivery_reconnect", "delivery_disconnected"])("agent status is not ready during %s", async (code) => {
	const f = await fixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	const owner = f.store.acquire(id);
	cleanup.push(owner.release);
	f.store.initialized(id, Date.now());
	f.store.connected(id, "live", Date.now());
	f.store.ensureProbe(id);
	const probe = f.store.pending(id);
	if (!probe) throw new Error("Expected readiness probe");
	f.store.transition(id, probe.id, "submitting");
	f.store.acknowledge(id, probe.id);
	const client: DeliveryClient = {
		check: async () => {},
		close() {},
		async *subscribe() {
			yield { type: "heartbeat" };
			throw new DeliveryFailure("Reconnect stream", code, "retry");
		},
	};
	const adapter: NativeAdapter = {
		connectionGeneration: "live",
		ready: async () => true,
		submit: async () => {
			throw new Error("No pending delivery expected");
		},
		reconcile: async () => ({ status: "unknown" }),
		close: async () => {},
	};
	const engine = new ReceiverEngine(f.store, id, owner.owner, client, adapter);
	cleanup.push(() => engine.close());
	await engine.tick();
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("ready");
	await engine.tick();
	expect(f.store.get(id).status.state).toBe("retrying");
	expect(f.store.connection(id)).toMatchObject({ active: true });
	expect(f.store.connection(id)?.verifiedAt).toBeTruthy();
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("connecting");
	f.store.recordStreamEvent(id, owner.owner, { type: "heartbeat" }, Date.now());
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("ready");
});

// Review r3953355393: handles may change while the stable identity/runtime pair stays the same.
test("review: resume follows a renamed identity after a normal lookup refreshes its catalog", async () => {
	const f = await fixture();
	const oldHandle = f.profiles[0].handle;
	const selected = await f.run([
		"agent",
		"use",
		oldHandle,
		"--receive",
		"paused",
		"--socket",
		join(f.root, "absent.sock"),
	]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	f.profiles[0].handle = "fixture/renamed";
	expect((await f.run(["whoami", "--agent"])).code).toBe(0);
	expect(f.storage.getIdentity(oldHandle, f.serverUrl)).toBeNull();
	expect(f.sessions.get("codex:native-task", f.serverUrl)?.handle).toBe(oldHandle);
	const resumed = await f.run(["delivery", "resume", "--receiver", id]);
	expect(resumed.code, resumed.stderr).toBe(0);
	expect(resumed.result.data.identity).toMatchObject({ id: f.profiles[0].id, runtimeId: f.profiles[0].agentAuthId });
});

test("resume rejects another configured server without changing the receiver's assignment", async () => {
	const f = await fixture();
	const selected = await f.run([
		"agent",
		"use",
		f.profiles[0].handle,
		"--receive",
		"paused",
		"--socket",
		join(f.root, "absent.sock"),
	]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	const assignment = f.sessions.get("codex:native-task", f.serverUrl);
	const result = await f.run(["delivery", "resume", "--receiver", id], {
		CODEX_THREAD_ID: "native-task",
		YELLO_SERVER_URL: "http://127.0.0.1:1",
	});
	expect(result.code).not.toBe(0);
	expect(result.result.error.code).toBe("receiver_server_mismatch");
	expect(f.sessions.get("codex:native-task", f.serverUrl)).toEqual(assignment);
});

// Review r3953449467: the first catalog entry for a profile need not be its assigned runtime.
test.each([
	"login",
	"logout",
])("review: assigned %s finds the matching runtime behind a stale alias", async (command) => {
	const f = await fixture();
	expect((await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"])).code).toBe(0);
	f.storage.setIdentity("fixture/aaa-stale", f.profiles[1].agentAuthId, f.serverUrl, { profileId: f.profiles[0].id });
	expect(f.storage.listIdentities(f.serverUrl)[0].agentId).toBe(f.profiles[1].agentAuthId);
	const result = await f.run([command, "--agent"]);
	expect(result.code, result.stderr).toBe(0);
	if (command === "logout") {
		expect(f.revoked.has(f.profiles[0].agentAuthId)).toBe(true);
		expect(f.revoked.has(f.profiles[1].agentAuthId)).toBe(false);
	} else expect(result.result.data.alreadyAuthorized).toBe(true);
});

// Review r3953449473: one removed source must not prevent recovery of the remaining chats.
test("review: a receiver can resume delivery for retained chats after explicitly forgetting a deleted saved chat", async () => {
	const f = await fixture();
	const retained = {
		...f.chats[0],
		chatId: crypto.randomUUID(),
		messages: [{ id: crypto.randomUUID(), content: "already checkpointed history" }],
	};
	f.chats.push(retained);
	const native = await channel(f, "deleted-source");
	expect(f.store.checkpoints(native.id)).toHaveLength(2);
	expect((await f.run(["delivery", "disable", "--receiver", native.id], native.context)).code).toBe(0);
	await until(() => !f.store.worker(native.id)?.running);
	const removedChatId = f.chats[0].chatId;
	f.chats.splice(0, 1);
	retained.messages.push({ id: crypto.randomUUID(), content: "message in surviving chat" });
	const forgotten = await f.run(
		["delivery", "forget-source", "--receiver", native.id, "--chat", removedChatId],
		native.context,
	);
	expect(forgotten.code, forgotten.stderr).toBe(0);
	expect(f.store.checkpoints(native.id)).toEqual([
		{ chatId: retained.chatId, generation: retained.generation, position: "1" },
	]);
	const resumed = await f.run(["delivery", "resume", "--receiver", native.id], native.context);
	expect(resumed.code, resumed.stderr).toBe(0);
	await until(() => native.events.length >= 2 || !f.store.get(native.id).enabled);
	if (native.events[1]?.type === "yello.probe")
		expect(await native.ack(native.events[1])).not.toHaveProperty("isError", true);
	await until(() => native.events.some((event) => event.type === "yello.delivery") || !f.store.get(native.id).enabled);
	expect(f.store.get(native.id).enabled).toBe(true);
	const event = native.events.find((event) => event.type === "yello.delivery");
	expect(event).toBeDefined();
	if (!event) throw new Error("Expected retained-chat delivery");
	expect(await native.ack(event)).not.toHaveProperty("isError", true);
	expect(f.store.checkpoints(native.id).find((cursor) => cursor.chatId === retained.chatId)?.position).toBe("2");
});

// Review r3953880881: a completed creation record cannot override a later explicit selection.
test.each(["login", "logout"])("assigned %s ignores completed provisioning for another identity", async (command) => {
	const f = await fixture();
	const context = { YELLO_AGENT_SESSION: "created-worker" };
	const key = "explicit:created-worker";
	f.storage.setProvisioning(key, f.serverUrl, {
		name: "Original",
		username: "original",
		phase: "complete",
		agentId: f.profiles[0].agentAuthId,
		identities: f.storage
			.listIdentities(f.serverUrl)
			.filter((identity) => identity.agentId === f.profiles[0].agentAuthId),
	});
	const original = f.storage.getProvisioning(key, f.serverUrl);
	expect((await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"], context)).code).toBe(0);
	const result = await f.run([command, "--agent"], context);
	expect(result.code, result.stderr).toBe(0);
	if (command === "logout") {
		expect(f.revoked.has(f.profiles[1].agentAuthId)).toBe(true);
		expect(f.revoked.has(f.profiles[0].agentAuthId)).toBe(false);
	} else {
		expect(result.result.data.alreadyAuthorized).toBe(true);
		expect(result.result.data.agent.id).toBe(f.profiles[1].id);
	}
	expect(f.storage.getProvisioning(key, f.serverUrl)).toEqual(original);
	expect(await f.storage.getAgentConnection(f.profiles[0].agentAuthId)).not.toBeNull();
});

test("absent socket paths resolve symlinked parents to one endpoint", () => {
	const root = mkdtempSync("/tmp/yello-absent-socket-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const alias = join(root, "alias");
	symlinkSync(root, alias, "dir");
	const context = codexContext("same-task");
	expect(intendedEndpoint(context, join(alias, "control.sock"))).toEqual(
		intendedEndpoint(context, join(root, "control.sock")),
	);
	expect(intendedEndpoint(context, join(alias, "missing", "control.sock"))).toEqual(
		intendedEndpoint(context, join(root, "missing", "control.sock")),
	);
});

test("dangling socket symlinks resolve absolute targets, relative targets, and chains", () => {
	const root = mkdtempSync("/tmp/yello-dangling-socket-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const context = codexContext("same-task");
	const target = join(root, "missing", "control.sock");
	symlinkSync(target, join(root, "absolute.sock"));
	symlinkSync("missing/control.sock", join(root, "relative.sock"));
	symlinkSync("relative.sock", join(root, "chain.sock"));
	symlinkSync("missing", join(root, "directory"), "dir");
	for (const alias of ["absolute.sock", "relative.sock", "chain.sock", "directory/control.sock"])
		expect(intendedEndpoint(context, join(root, alias))).toEqual(intendedEndpoint(context, target));
});

test("socket symlink cycles fail with a bounded error", () => {
	const root = mkdtempSync("/tmp/yello-cyclic-socket-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	symlinkSync("second.sock", join(root, "first.sock"));
	symlinkSync("first.sock", join(root, "second.sock"));
	expect(() => intendedEndpoint(codexContext("same-task"), join(root, "first.sock"))).toThrow(
		"too many symbolic links",
	);
});

test("a pending batch keeps verified status ready while stream consumption is paused", async () => {
	const f = await fixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", join(f.root, "absent.sock")]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = selected.result.data.delivery.receiverId as string;
	const owner = f.store.acquire(id);
	cleanup.push(owner.release);
	f.store.initialized(id, Date.now() - 90_000);
	f.store.connected(id, "live", Date.now());
	f.store.ensureProbe(id);
	const probe = f.store.pending(id);
	if (!probe) throw new Error("Expected readiness probe");
	f.store.transition(id, probe.id, "submitting");
	f.store.acknowledge(id, probe.id);
	const source = { chatId: crypto.randomUUID(), generation: new Date().toISOString(), position: "0" };
	f.store.streamSource(id, source);
	f.store.enqueue(
		id,
		[
			{
				source: { chatId: source.chatId, generation: source.generation },
				start: "0",
				end: "1",
				tail: "1",
				messages: [
					{
						position: "0",
						messageId: "pending-message",
						fromAgentId: f.profiles[1].id,
						toAgentId: f.profiles[0].id,
						createdAt: source.generation,
					},
				],
			},
		],
		Date.now(),
	);
	const pending = f.store.pending(id);
	if (!pending) throw new Error("Expected message");
	f.store.transition(id, pending.id, "accepted", { harness: "codex", turnId: "pending-turn" });
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("ready");
	f.store.status(id, { state: "needs_attention", code: "receipt_overdue" });
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("needs_attention");
	f.store.acknowledge(id, pending.id);
	f.store.status(id, { state: "listening" });
	expect((await f.run(["agent", "status"])).result.data.delivery.state).toBe("verifying");
});
