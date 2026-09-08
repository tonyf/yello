import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { FileAgentStorage } from "@/lib/agent-storage";
import { claudeContext, codexContext } from "@/lib/session-context";
import { SessionStore } from "@/lib/session-store";
import { fixtureDeliveryStream } from "../../../e2e/delivery-stream-fixture";
import { ReceiverStore } from "./store";
import type { Endpoint, Receiver } from "./types";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const peerId = "10000000-0000-4000-8000-000000000002";
const batch: DeliveryBatch = {
	source: { chatId: "30000000-0000-4000-8000-000000000001", generation: "2026-09-07T00:00:00.000Z" },
	start: "0",
	end: "1",
	tail: "1",
	messages: [
		{
			position: "0",
			messageId: "m1",
			fromAgentId: peerId,
			toAgentId: identityId,
			createdAt: "2026-09-07T00:00:00.000Z",
		},
	],
};

async function fixture() {
	const root = mkdtempSync("/tmp/yello-channel-process-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const subjects: string[] = [];
	const requests: string[] = [];
	let replaced = false;
	let unavailable = false;
	let blocked = false;
	let blockedRequests = 0;
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(path);
			if (path === "/api/delivery/stream" && blocked) {
				blockedRequests++;
				return new Promise<Response>((resolve) =>
					request.signal.addEventListener("abort", () => resolve(new Response(null, { status: 503 })), {
						once: true,
					}),
				);
			}
			if (unavailable) return new Response("Temporarily unavailable", { status: 503 });
			const token = request.headers.get("authorization")?.split(" ")[1];
			if (token) subjects.push(JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub);
			if (path === "/api/delivery/stream")
				return fixtureDeliveryStream(
					request,
					{ identityId, runtimeId },
					() => [batch],
					() => (replaced ? "source_changed" : undefined),
				);

			if (path === `/api/chats/${batch.source.chatId}/messages`)
				return Response.json({
					data: [
						{
							seqNum: 0,
							body: JSON.stringify({
								chatId: batch.source.chatId,
								fromAgentId: peerId,
								toAgentId: identityId,
								clientMessageId: "m1",
								content: "A message for both receivers",
								contentSha256: "hash",
								signature: { kid: "key", alg: "EdDSA", value: "signature", createdAt: batch.source.generation },
							}),
						},
					],
				});
			return new Response("Unexpected request", { status: 404 });
		},
	});
	cleanup.push(() => server.stop(true));
	const serverUrl = server.url.origin;
	const storage = new FileAgentStorage(join(root, "agent-auth-v2", "state.json"));
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "host-1",
		providerName: "Yello",
		issuer: `${serverUrl}/api/auth`,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: ["chats:list", "chats:read"].map((capability) => ({ capability, status: "active" as const })),
		createdAt: Date.now(),
	});
	const savedCredentials = readFileSync(storage.file, "utf8");
	const store = new ReceiverStore(join(root, "delivery", "receivers.sqlite"));
	cleanup.push(() => store.close());
	function receiver(sessionId: string, endpoint?: Endpoint) {
		const target = endpoint ?? { harness: "claude" as const, sessionId };
		const assignment = new SessionStore(store).select({
			context: target.harness === "claude" ? claudeContext(target.sessionId) : codexContext(target.threadId),
			serverUrl,
			identityId,
			runtimeId,
			handle: "owner/agent",
			endpoint: target,
		});
		if (!assignment.receiverId) throw new Error("Missing fixture receiver");
		const config = store.get(assignment.receiverId).receiver;
		store.streamSource(config.id, { ...batch.source, position: "0" });
		store.initialized(config.id, Date.now());
		store.enqueue(config.id, [batch], Date.now());
		return config;
	}
	return {
		root,
		store,
		receiver,
		subjects,
		requests,
		storage,
		savedCredentials,
		block: (value: boolean) => {
			blocked = value;
		},
		blockedRequests: () => blockedRequests,
		unavailable: (value: boolean) => {
			unavailable = value;
		},
		replace: () => {
			replaced = true;
		},
	};
}

async function connect(root: string, receiver: Receiver) {
	const [command, ...args] = invocation();
	const transport = new StdioClientTransport({
		command,
		args: [...args, "hook", "channel"],
		env: {
			YELLO_CONFIG_DIR: root,
			YELLO_SENTRY_DSN: "",
			CLAUDE_CODE_SESSION_ID: receiver.endpoint.harness === "claude" ? receiver.endpoint.sessionId : "",
			YELLO_SERVER_URL: receiver.serverUrl,
			YELLO_AGENT: "wrong/identity",
		},
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	const client = new Client({ name: "existing-claude-test", version: "1" });
	const events: Array<{ content: string }> = [];
	client.fallbackNotificationHandler = async (message) => {
		if (message.method === "notifications/claude/channel") events.push(message.params as { content: string });
	};
	cleanup.push(() => client.close());
	await client.connect(transport);
	await until(() => events.length === 1);
	const notification = events.shift();
	if (!notification || !receiver.assignment) throw new Error("Missing assigned readiness probe");
	const revision = receiver.assignment.revision;
	const probe = JSON.parse(notification.content);
	expect(probe.type).toBe("yello.probe");
	expect(
		await client.callTool({
			name: "acknowledge_batch",
			arguments: {
				batchId: probe.batchId,
				receiverId: receiver.id,
				revision,
				connectionGeneration: probe.connectionGeneration,
			},
		}),
	).not.toHaveProperty("isError", true);
	const call = (name: string, batchId: string) =>
		client.callTool({
			name,
			arguments: {
				batchId,
				receiverId: receiver.id,
				revision,
			},
		});
	return { client, events, call, stderr: () => stderr };
}
async function until(check: () => boolean) {
	const deadline = Date.now() + 5000;
	while (!check() && Date.now() < deadline) await Bun.sleep(20);
	expect(check()).toBe(true);
}

test("two real MCP stdio workers share existing credentials with independent receipt and shutdown", async () => {
	const f = await fixture();
	const first = f.receiver("session-one");
	const second = f.receiver("session-two");
	const a = await connect(f.root, first);
	const b = await connect(f.root, second);
	await until(() => a.events.length === 1 && b.events.length === 1);
	const firstBatch = JSON.parse(a.events[0].content).batchId;
	const secondBatch = JSON.parse(b.events[0].content).batchId;
	expect(firstBatch).not.toBe(secondBatch);
	expect(f.store.pending(first.id)?.phase).not.toBe("prepared");
	const read = await a.call("read_batch", firstBatch);
	expect(read).not.toHaveProperty("isError", true);
	expect(JSON.stringify(read)).toContain("A message for both receivers");
	expect(await a.call("acknowledge_batch", secondBatch)).toMatchObject({
		isError: true,
	});
	expect(await a.call("acknowledge_batch", firstBatch)).not.toHaveProperty("isError", true);
	expect(f.store.pending(first.id)).toBeNull();
	expect(f.store.pending(second.id)?.id).toBe(secondBatch);
	expect(await a.call("acknowledge_batch", firstBatch)).not.toHaveProperty("isError", true);
	await a.client.close();
	await b.client.close();
	await until(() => f.store.db.query("SELECT * FROM worker_lock").all().length === 0);
	expect(f.subjects.length).toBeGreaterThan(3);
	expect(new Set(f.subjects)).toEqual(new Set([runtimeId]));
	expect(readFileSync(f.storage.file, "utf8")).toBe(f.savedCredentials);
	expect(a.stderr()).toBe("");
	expect(b.stderr()).toBe("");
	expect(statSync(join(f.root, "delivery", "receivers.sqlite")).mode & 0o777).toBe(0o600);
});

function invocation() {
	const entry = resolve(process.env.YELLO_TEST_CLI_PATH ?? "src/index.ts");
	return /\.[jt]s$/.test(entry) ? [process.execPath, entry] : [entry];
}

test.each([false, true])("a real Codex worker delivers and acknowledges after startup outage=%s", async (outage) => {
	const f = await fixture();
	const socketPath = join(f.root, "control.sock");
	let nativeSocket: { send(data: string): unknown } | undefined;
	const submitted: unknown[] = [];
	const server = Bun.serve({
		unix: socketPath,
		fetch(request, server) {
			if (server.upgrade(request)) return;
			return new Response("bad", { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const message = JSON.parse(String(data));
				nativeSocket = socket;
				if (message.id === undefined) return;
				let result: unknown = {};
				if (message.method === "thread/list") result = { data: [{ id: "existing-task" }], nextCursor: null };
				if (message.method === "thread/read")
					result = { thread: { id: "existing-task", status: { type: "idle" } } };
				if (message.method === "turn/start") {
					submitted.push(message.params);
					result = { turn: { id: "native-turn" } };
				}
				if (message.method === "thread/turns/list")
					result = { data: [{ id: "native-turn", status: "inProgress", items: [] }], nextCursor: null };
				socket.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
			},
		},
	});
	cleanup.push(() => server.stop(true));
	const receiver = f.receiver("existing-task", { harness: "codex", threadId: "existing-task", socketPath });
	f.unavailable(outage);
	const child = Bun.spawn([...invocation(), "delivery", "run", "--receiver", receiver.id], {
		env: { ...process.env, YELLO_CONFIG_DIR: f.root, YELLO_SENTRY_DSN: "" },
		stdout: "pipe",
		stderr: "pipe",
	});
	cleanup.push(async () => {
		child.kill();
		await child.exited;
	});
	if (outage) {
		await until(() => f.store.get(receiver.id).status.state === "retrying" || child.exitCode !== null);
		expect(child.exitCode).toBeNull();
		expect(f.store.get(receiver.id).status.state).toBe("retrying");
		f.unavailable(false);
	}
	for (const kind of ["probe", "messages"] as const) {
		await until(() => f.store.pending(receiver.id)?.phase === "accepted");
		const pending = f.store.pending(receiver.id);
		if (!pending) throw new Error("Expected pending event");
		expect(pending.kind ?? "messages").toBe(kind);
		nativeSocket?.send(
			JSON.stringify({
				method: "turn/completed",
				params: { threadId: "existing-task", turn: { id: "native-turn", status: "completed" } },
			}),
		);
		// Completion is not receipt: retain the event until an explicit CLI acknowledgement.
		await Bun.sleep(150);
		expect(f.store.pending(receiver.id)?.id).toBe(pending.id);
		const args = [
			"delivery",
			"ack",
			"--receiver",
			receiver.id,
			"--batch",
			pending.id,
			"--revision",
			pending.assignmentRevision,
		];
		if (pending.kind === "probe") args.push("--connection", pending.connectionGeneration);
		const ack = Bun.spawn([...invocation(), ...args], {
			env: {
				...process.env,
				YELLO_CONFIG_DIR: f.root,
				YELLO_NATIVE_CONTEXT: "codex:existing-task",
				CODEX_THREAD_ID: "existing-task",
				YELLO_SENTRY_DSN: "",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, output, error] = await Promise.all([
			ack.exited,
			new Response(ack.stdout).text(),
			new Response(ack.stderr).text(),
		]);
		expect(code, output + error).toBe(0);
	}
	await until(() => f.store.pending(receiver.id) === null);
	expect(submitted).toHaveLength(2);
	child.kill("SIGTERM");
	await child.exited;
	expect(await new Response(child.stdout).text()).toBe("");
	expect(await new Response(child.stderr).text()).toBe("");
	expect(f.store.worker(receiver.id)).toBeNull();
	expect(f.store.checkpoints(receiver.id)[0].position).toBe("1");
});

test("read tools reject replaced sources without fetching message bodies", async () => {
	const f = await fixture();
	const receiver = f.receiver("session-one");
	const native = await connect(f.root, receiver);
	await until(() => native.events.length === 1);
	const batchId = JSON.parse(native.events[0].content).batchId;
	f.replace();
	expect(await native.call("read_batch", batchId)).toMatchObject({
		isError: true,
	});
	expect(f.requests.some((path) => path.endsWith("/messages"))).toBe(false);
	expect(f.store.pending(receiver.id)?.id).toBe(batchId);
});

test("explicit resolution requires a disabled receiver and an exited worker; resume retains its checkpoint", async () => {
	const f = await fixture();
	const receiver = f.receiver("session-one");
	const pending = f.store.pending(receiver.id);
	if (!pending) throw new Error("missing fixture batch");
	f.store.transition(receiver.id, pending.id, "submitting");
	expect(() => f.store.resolve(receiver.id, pending.id, "received")).toThrow("Disable the receiver");
	const lock = f.store.acquire(receiver.id);
	f.store.disable(receiver.id);
	expect(() => f.store.resolve(receiver.id, pending.id, "received")).toThrow("already owns");
	lock.release();
	f.store.resolve(receiver.id, pending.id, "retry");
	expect(f.store.pending(receiver.id)?.phase).toBe("prepared");
	f.store.enable(receiver.id);
	f.store.transition(receiver.id, pending.id, "submitting");
	f.store.disable(receiver.id);
	f.store.resolve(receiver.id, pending.id, "received");
	f.store.enable(receiver.id);
	expect(f.store.get(receiver.id).enabled).toBe(true);
	expect(f.store.pending(receiver.id)).toBeNull();
	expect(f.store.checkpoints(receiver.id)[0].position).toBe("1");
});

test("pausing Claude interrupts a blocked handshake and keeps its MCP channel alive", async () => {
	const f = await fixture();
	const receiver = f.receiver("blocked-session");
	f.block(true);
	const [command, ...args] = invocation();
	const transport = new StdioClientTransport({
		command,
		args: [...args, "hook", "channel"],
		env: {
			YELLO_CONFIG_DIR: f.root,
			YELLO_SENTRY_DSN: "",
			CLAUDE_CODE_SESSION_ID: "blocked-session",
			YELLO_SERVER_URL: receiver.serverUrl,
		},
		stderr: "pipe",
	});
	const client = new Client({ name: "blocked-channel-test", version: "1" });
	cleanup.push(() => client.close());
	let notifications = 0;
	client.fallbackNotificationHandler = async () => {
		notifications++;
	};
	await client.connect(transport);
	await until(() => f.blockedRequests() > 0);
	const sessions = new SessionStore(f.store);
	const started = Date.now();
	sessions.setPreference(receiver.assignment.contextKey, receiver.serverUrl, "paused");
	await until(() => !f.store.worker(receiver.id)?.running);
	expect(Date.now() - started).toBeLessThan(2000);
	expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("acknowledge_batch");
	expect(f.store.pending(receiver.id)?.phase).toBe("prepared");
	f.block(false);
	sessions.setPreference(receiver.assignment.contextKey, receiver.serverUrl, "auto");
	await until(() => notifications > 0);
	expect(f.store.worker(receiver.id)?.running).toBe(true);
});

test.each([
	"initialize",
	"thread/list",
	"thread/read",
])("identity-switch shutdown cancels a blocked Codex %s request", async (blockedMethod) => {
	const f = await fixture();
	const socketPath = join(f.root, "blocked.sock");
	let blocked = false;
	const server = Bun.serve({
		unix: socketPath,
		fetch(request, server) {
			if (server.upgrade(request)) return;
			return new Response(null, { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const message = JSON.parse(String(data));
				if (message.id === undefined) return;
				if (message.method === blockedMethod) {
					blocked = true;
					return;
				}
				const result = message.method === "thread/list" ? { data: [{ id: "blocked-task" }], nextCursor: null } : {};
				socket.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
			},
		},
	});
	cleanup.push(() => server.stop(true));
	const receiver = f.receiver("blocked-task", { harness: "codex", threadId: "blocked-task", socketPath });
	const child = Bun.spawn([...invocation(), "delivery", "run", "--receiver", receiver.id], {
		env: { ...process.env, YELLO_CONFIG_DIR: f.root, YELLO_SENTRY_DSN: "" },
		stdout: "ignore",
		stderr: "pipe",
	});
	cleanup.push(async () => {
		if (child.exitCode === null) child.kill();
		await child.exited;
	});
	await until(() => blocked);
	const sessions = new SessionStore(f.store);
	const selection = {
		context: codexContext("blocked-task"),
		serverUrl: receiver.serverUrl,
		identityId: peerId,
		runtimeId: crypto.randomUUID(),
		handle: "owner/other",
		preference: "manual" as const,
	};
	expect(sessions.select(selection).state).toBe("switching");
	const started = Date.now();
	f.store.stopWorker(receiver.id);
	await until(() => child.exitCode !== null);
	expect(Date.now() - started).toBeLessThan(2000);
	expect(f.store.worker(receiver.id)).toBeNull();
	expect(sessions.select(selection).identityId).toBe(peerId);
	expect(f.store.pending(receiver.id)?.phase).toBe("prepared");
});
