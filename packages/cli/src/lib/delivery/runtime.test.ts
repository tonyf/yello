import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { fixtureDeliveryStream } from "../../../e2e/delivery-stream-fixture";
import { FileAgentStorage } from "../agent-storage";
import { claudeContext } from "../session-context";
import { sessionStatus } from "../session-service";
import { openSessions } from "../session-store";
import { WORKER_STOP_WAIT_MS } from "./constants";

/*
 * Process-level tests: the Claude channel (`hook channel`) and the Codex worker (`delivery run`) run as
 * real CLI subprocesses against a loopback Yello API with freshly generated credentials.
 */

const packageRoot = resolve(import.meta.dir, "../../..");
const entry = resolve(import.meta.dir, "../../index.ts");
const CAPABILITIES = ["profile:read", "chats:list", "chats:read", "chats:send"];
const PEER_ID = "10000000-0000-4000-8000-000000000003";
const ENVIRONMENT = [
	"YELLO_CONFIG_DIR",
	"YELLO_SERVER_URL",
	"YELLO_AGENT_SESSION",
	"CODEX_THREAD_ID",
	"CODEX_HOME",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_PID",
] as const;
/** Apply the fixture's environment to this process for in-process status calls. */
function useEnvironment(values: Partial<Record<(typeof ENVIRONMENT)[number], string>>) {
	for (const key of ENVIRONMENT) {
		const value = values[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}
const savedEnvironment = Object.fromEntries(ENVIRONMENT.map((key) => [key, process.env[key]]));
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	for (const key of ENVIRONMENT) {
		if (savedEnvironment[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnvironment[key];
	}
});

async function until(check: () => boolean, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (!check() && Date.now() < deadline) await Bun.sleep(25);
	expect(check()).toBe(true);
}

function profile(name: string) {
	const now = new Date().toISOString();
	return {
		id: crypto.randomUUID(),
		agentAuthId: crypto.randomUUID(),
		handle: `fixture/${name}`,
		username: name,
		kind: "ephemeral",
		name,
		description: null,
		image: null,
		visibility: "private",
		userId: "fixture-owner",
		organizationId: null,
		createdAt: now,
		updatedAt: now,
	};
}
type Profile = ReturnType<typeof profile>;
type Chat = {
	identityId: string;
	chatId: string;
	generation: string;
	messages: Array<{ id: string; content: string }>;
};

function batches(chats: Chat[], identityId: string): DeliveryBatch[] {
	return chats
		.filter((chat) => chat.identityId === identityId)
		.map((chat) => ({
			source: { chatId: chat.chatId, generation: chat.generation },
			start: "0",
			end: String(chat.messages.length),
			tail: String(chat.messages.length),
			messages: chat.messages.map((message, position) => ({
				position: String(position),
				messageId: message.id,
				fromAgentId: PEER_ID,
				toAgentId: identityId,
				createdAt: chat.generation,
			})),
		}));
}

function messageRecords(chat: Chat) {
	return chat.messages.map((message, seqNum) => ({
		seqNum,
		body: JSON.stringify({
			chatId: chat.chatId,
			fromAgentId: PEER_ID,
			toAgentId: chat.identityId,
			clientMessageId: message.id,
			content: message.content,
			contentSha256: "fixture",
			signature: { kid: "fixture", alg: "EdDSA", value: "fixture", createdAt: chat.generation },
		}),
	}));
}

/** Verifies the EdDSA agent JWT against the runtime's enrolled public key and returns its subject. */
async function authenticate(request: Request, keys: Map<string, CryptoKey>) {
	const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
	if (!token) return null;
	const [header, payload, signature] = token.split(".");
	if (!header || !payload || !signature) return null;
	const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub?: string; exp?: number };
	const key = claims.sub ? keys.get(claims.sub) : undefined;
	if (!key || !claims.exp || claims.exp * 1000 < Date.now()) return null;
	const valid = await crypto.subtle.verify(
		{ name: "Ed25519" },
		key,
		Buffer.from(signature, "base64url"),
		Buffer.from(`${header}.${payload}`),
	);
	return valid ? (claims.sub ?? null) : null;
}

async function createFixture() {
	const root = mkdtempSync(join(tmpdir(), "yello-delivery-runtime-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "home"), { recursive: true });
	const profiles = [profile("one"), profile("two")];
	const chats: Chat[] = profiles.map((profile) => ({
		identityId: profile.id,
		chatId: crypto.randomUUID(),
		generation: new Date().toISOString(),
		messages: [],
	}));
	const keys = new Map<string, CryptoKey>();
	const requests: Array<{ path: string; method: string; runtimeId: string | null }> = [];

	async function route(request: Request, path: string, profile: Profile) {
		if (path === "/api/agents/self") return Response.json(profile);
		if (path === "/api/delivery/stream")
			return fixtureDeliveryStream(request, { identityId: profile.id, runtimeId: profile.agentAuthId }, () =>
				batches(chats, profile.id),
			);
		const chat = chats.find(
			(chat) => chat.identityId === profile.id && path === `/api/chats/${chat.chatId}/messages`,
		);
		if (chat && request.method === "GET") return Response.json({ data: messageRecords(chat) });
		return Response.json({ error: "not_found", message: `Unexpected fixture request ${path}` }, { status: 404 });
	}
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 255,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/api/auth/agent/status")
				return Response.json({
					agent_id: new URL(request.url).searchParams.get("agent_id") ?? "",
					status: "active",
					mode: "delegated",
					agent_capability_grants: CAPABILITIES.map((capability) => ({ capability, status: "active" })),
				});
			const runtimeId = await authenticate(request, keys);
			requests.push({ path, method: request.method, runtimeId });
			const profile = profiles.find((profile) => profile.agentAuthId === runtimeId);
			if (!runtimeId || !profile)
				return Response.json({ code: "auth_expired", error: "auth_expired" }, { status: 401 });
			return route(request, path, profile);
		},
	});
	cleanup.push(() => server.stop(true));
	const serverUrl = server.url.origin;

	const storage = new FileAgentStorage(join(root, "agent-auth-v2", "state.json"));
	await storage.ensureHostIdentity();
	await storage.setProviderConfig(`${serverUrl}/api/auth`, {
		version: "1",
		provider_name: "Yello",
		description: "Loopback delivery fixture",
		issuer: `${serverUrl}/api/auth`,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { status: "/agent/status" },
	});
	for (const profile of profiles) {
		const agentKeypair = await generateKeypair();
		keys.set(
			profile.agentAuthId,
			await crypto.subtle.importKey("jwk", { ...agentKeypair.publicKey, ext: true }, { name: "Ed25519" }, false, [
				"verify",
			]),
		);
		await storage.setAgentConnection(profile.agentAuthId, {
			agentId: profile.agentAuthId,
			hostId: "fixture-host",
			providerName: "Yello",
			issuer: `${serverUrl}/api/auth`,
			mode: "delegated",
			agentKeypair,
			createdAt: Date.now(),
			capabilityGrants: CAPABILITIES.map((capability) => ({ capability, status: "active" as const })),
		});
		storage.setIdentity(profile.handle, profile.agentAuthId, serverUrl, {
			profileId: profile.id,
			name: profile.name,
			kind: "ephemeral",
		});
	}

	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		AI_AGENT: "test",
		HOME: join(root, "home"),
		CODEX_HOME: join(root, "codex-home"),
		YELLO_CONFIG_DIR: root,
		YELLO_SERVER_URL: serverUrl,
		YELLO_SENTRY_DSN: "",
		YELLO_AGENT_SESSION: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		CLAUDE_PID: "",
	};
	function spawn(args: string[], context: Record<string, string> = {}) {
		const child = Bun.spawn([process.execPath, entry, ...args], {
			cwd: packageRoot,
			env: { ...env, ...context },
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		cleanup.push(async () => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
			await child.exited;
		});
		const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
		return { child, output };
	}
	async function run(args: string[], context: Record<string, string> = {}) {
		const { child, output } = spawn(args, context);
		const [code, [stdout, stderr]] = await Promise.all([child.exited, output]);
		let result: { data?: Record<string, unknown>; error?: { code: string; message: string } } = {};
		try {
			result = JSON.parse(stdout || stderr);
		} catch {
			/* asserted by callers through code/stderr */
		}
		return { code, stdout, stderr, data: result.data ?? {}, error: result.error };
	}
	const store = openSessions(join(root, "delivery", "receivers.sqlite"));
	cleanup.push(() => store.close());
	return {
		root,
		serverUrl,
		profiles,
		chats,
		requests,
		env,
		spawn,
		run,
		store,
		message(index = 0, content = `message ${crypto.randomUUID()}`) {
			const message = { id: crypto.randomUUID(), content };
			chats[index].messages.push(message);
			return message;
		},
	};
}
type Fixture = Awaited<ReturnType<typeof createFixture>>;

type ChannelEvent = {
	type: string;
	batchId: string;
	receiverId: string;
	identityId: string;
	assignmentRevision: string;
	connectionGeneration?: string;
	messages?: Array<{ messageId: string }>;
};

async function connectChannel(f: Fixture, context: Record<string, string>) {
	const client = new Client({ name: "claude-fixture", version: "1" });
	const events: ChannelEvent[] = [];
	const meta: Array<Record<string, unknown>> = [];
	client.fallbackNotificationHandler = async (notification) => {
		if (notification.method !== "notifications/claude/channel") return;
		const params = notification.params as { content: string; meta: Record<string, unknown> };
		events.push(JSON.parse(params.content));
		meta.push(params.meta);
	};
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [entry, "hook", "channel"],
		cwd: packageRoot,
		env: { ...f.env, ...context },
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	cleanup.push(() => client.close().catch(() => {}));
	await client.connect(transport);
	const call = (name: string, event: ChannelEvent, overrides: Record<string, string> = {}) =>
		client.callTool({
			name,
			arguments: {
				batchId: event.batchId,
				receiverId: event.receiverId,
				revision: event.assignmentRevision,
				...(event.connectionGeneration ? { connectionGeneration: event.connectionGeneration } : {}),
				...overrides,
			},
		}) as Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>;
	return { client, transport, events, meta, call, stderr: () => stderr, pid: () => transport.pid };
}

test("hook channel refuses to run outside a Claude session", async () => {
	const f = await createFixture();
	const result = await f.run(["hook", "channel"]);
	expect(result.code).not.toBe(0);
	expect(result.error?.code).toBe("session_integration_required");
	expect(result.stdout).toBe("");
	expect(f.store.receivers.list()).toEqual([]);
});

test("the Claude channel initializes, verifies its connection with a probe, delivers and reads a batch, and releases the lock on exit", async () => {
	const f = await createFixture();
	const context = { CLAUDE_CODE_SESSION_ID: "main-session", CLAUDE_PID: String(process.pid) };
	f.message(0, "history before selection");
	const selected = await f.run(["agent", "use", f.profiles[0].handle], context);
	expect(selected.code, selected.stderr).toBe(0);
	const id = (selected.data as { delivery: { receiverId: string } }).delivery.receiverId;
	const revision = (selected.data as { identity: { revision: string } }).identity.revision;
	expect(f.store.receivers.worker(id)).toBeNull();

	const channel = await connectChannel(f, context);
	const capabilities = channel.client.getServerCapabilities();
	expect(capabilities?.experimental).toHaveProperty("claude/channel");
	expect((await channel.client.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
		"acknowledge_batch",
		"read_batch",
	]);
	expect(channel.client.getInstructions()).toContain("acknowledge_batch");

	// The channel claims the endpoint and proves the push path with a probe before any message.
	await until(() => channel.events.length === 1);
	const probe = channel.events[0];
	expect(probe).toMatchObject({ type: "yello.probe", receiverId: id, assignmentRevision: revision });
	expect(probe.connectionGeneration).toBeTruthy();
	expect(channel.meta[0]).toMatchObject({ batch_id: probe.batchId, receiver_id: id, assignment_revision: revision });
	const worker = f.store.receivers.worker(id);
	expect(worker).toMatchObject({ running: true, pid: channel.pid() });
	expect(f.store.receivers.head(id)).toMatchObject({ id: probe.batchId, kind: "probe", phase: "offered" });
	expect(f.store.receivers.connection(id)).toMatchObject({ generation: probe.connectionGeneration, active: true });
	expect(f.store.receivers.connection(id)?.verifiedAt).toBeUndefined();
	useEnvironment({ YELLO_CONFIG_DIR: f.root, YELLO_SERVER_URL: f.serverUrl });
	const status = () => sessionStatus(f.store, claudeContext("main-session"), f.serverUrl);
	expect((await status()).delivery).toMatchObject({ state: "awaiting_receipt", queued: 1 });

	// A probe receipt must carry the connection generation it proves.
	const rejected = await channel.call("acknowledge_batch", { ...probe, connectionGeneration: undefined });
	expect(rejected.isError).toBe(true);
	expect(rejected.content[0].text).toContain("connectionGeneration");
	const wrongConnection = await channel.call("acknowledge_batch", probe, { connectionGeneration: "stale" });
	expect(wrongConnection.isError).toBe(true);
	const verified = await channel.call("acknowledge_batch", probe);
	expect(verified.isError).not.toBe(true);
	expect(JSON.parse(verified.content[0].text)).toEqual({ acknowledged: true, advanced: true });
	expect(f.store.receivers.connection(id)?.verifiedAt).toBeGreaterThan(0);
	expect(f.store.receivers.head(id)).toBeNull();
	expect((await status()).delivery).toMatchObject({ state: "ready", queued: 0 });
	// Repeated receipts are idempotent.
	expect(JSON.parse((await channel.call("acknowledge_batch", probe)).content[0].text)).toEqual({
		acknowledged: true,
		advanced: false,
	});

	// A message published after selection arrives as one batch; history stays behind the checkpoint.
	const incoming = f.message(0, "hello from the fixture");
	await until(() => channel.events.length === 2);
	const batch = channel.events[1];
	expect(batch).toMatchObject({ type: "yello.delivery", receiverId: id, identityId: f.profiles[0].id });
	expect(batch.messages?.map((message) => message.messageId)).toEqual([incoming.id]);
	expect(channel.meta[1]).toMatchObject({ batch_id: batch.batchId, chat_id: f.chats[0].chatId });
	expect(f.store.receivers.head(id)).toMatchObject({ id: batch.batchId, phase: "offered", offer: { via: "claude" } });
	expect((await status()).delivery.state).toBe("awaiting_receipt");
	const read = await channel.call("read_batch", batch);
	expect(read.isError).not.toBe(true);
	const contents = JSON.parse(read.content[0].text) as {
		batchId: string;
		chatId: string;
		messages: Array<{ type: string; message: { content: string; clientMessageId: string } }>;
	};
	expect(contents).toMatchObject({ batchId: batch.batchId, chatId: f.chats[0].chatId, identityId: f.profiles[0].id });
	expect(contents.messages.map((record) => record.message.content)).toEqual([incoming.content]);
	expect(f.requests.filter((request) => request.path.endsWith("/messages"))).toHaveLength(1);
	// Receipts for another receiver or revision are refused.
	expect((await channel.call("acknowledge_batch", batch, { receiverId: crypto.randomUUID() })).isError).toBe(true);
	expect((await channel.call("acknowledge_batch", batch, { revision: crypto.randomUUID() })).isError).toBe(true);
	const acknowledged = await channel.call("acknowledge_batch", batch);
	expect(acknowledged.isError).not.toBe(true);
	expect(f.store.receivers.head(id)).toBeNull();
	expect(f.store.receivers.checkpoints(id)).toEqual([
		{ chatId: f.chats[0].chatId, generation: f.chats[0].generation, position: "2" },
	]);
	expect((await status()).delivery.state).toBe("ready");
	expect(new Set(f.requests.map((request) => request.runtimeId))).toEqual(new Set([f.profiles[0].agentAuthId]));

	// Closing the transport ends the process, which releases the endpoint lock.
	const pid = channel.pid();
	await channel.client.close();
	await until(() => !f.store.receivers.worker(id)?.running);
	expect(f.store.receivers.worker(id)).toBeNull();
	expect(pid).toBeTruthy();
	expect(f.store.receivers.connection(id)?.active).toBe(false);
	const after = (await status()).delivery as { state: string; resumeCommand?: string };
	expect(after.state).toBe("needs_setup");
	expect(after.resumeCommand).toContain("--resume");
	expect(channel.stderr()).toBe("");
}, 15_000);

test("a Codex worker with an absent socket keeps retrying and releases its lock on SIGTERM", async () => {
	const f = await createFixture();
	const context = { CODEX_THREAD_ID: "native-task" };
	const socket = join(f.root, "absent.sock");
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", socket], context);
	expect(selected.code, selected.stderr).toBe(0);
	const id = (selected.data as { delivery: { receiverId: string; code: string } }).delivery.receiverId;
	expect((selected.data as { delivery: { code: string } }).delivery.code).toBe("codex_socket_unavailable");
	expect(f.store.receivers.get(id).initialDone).toBe(true);
	expect(f.store.receivers.worker(id)).toBeNull();

	const worker = f.spawn(["delivery", "run", "--receiver", id]);
	await until(() => f.store.receivers.worker(id)?.running === true);
	expect(f.store.receivers.worker(id)?.pid).toBe(worker.child.pid);
	await until(() => f.store.receivers.get(id).status.state === "retrying");
	expect(f.store.receivers.get(id)).toMatchObject({
		enabled: true,
		status: { state: "retrying", code: "codex_unavailable" },
	});
	expect(f.store.receivers.get(id).status.retryAt).toBeGreaterThan(Date.now() - 1000);
	expect(worker.child.exitCode).toBeNull();
	useEnvironment({ YELLO_CONFIG_DIR: f.root, YELLO_SERVER_URL: f.serverUrl, CODEX_THREAD_ID: "native-task" });
	expect((await sessionStatus(f.store)).delivery).toMatchObject({ state: "connecting", worker: { running: true } });
	// A second worker cannot claim the same endpoint.
	const duplicate = await f.run(["delivery", "run", "--receiver", id]);
	expect(duplicate.code).not.toBe(0);
	expect(duplicate.error?.code).toBe("receiver_locked");
	expect(f.store.receivers.worker(id)?.pid).toBe(worker.child.pid);

	worker.child.kill("SIGTERM");
	const code = await worker.child.exited;
	const [stdout, stderr] = await worker.output;
	expect(code, stderr).toBe(0);
	expect(stdout).toBe("");
	expect(stderr).toBe("");
	expect(f.store.receivers.worker(id)).toBeNull();
	expect(f.store.receivers.get(id)).toMatchObject({ enabled: true, status: { state: "stopped" } });
	expect((await sessionStatus(f.store)).delivery.state).toBe("needs_setup");
});

test("selecting another identity signals the running Codex worker, which exits before the switch completes", async () => {
	const f = await createFixture();
	const context = { CODEX_THREAD_ID: "native-task" };
	const socket = join(f.root, "absent.sock");
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", socket], context);
	expect(selected.code, selected.stderr).toBe(0);
	const id = (selected.data as { delivery: { receiverId: string } }).delivery.receiverId;
	const worker = f.spawn(["delivery", "run", "--receiver", id]);
	await until(() => f.store.receivers.worker(id)?.running === true);
	await until(() => f.store.receivers.get(id).status.state === "retrying");

	const started = Date.now();
	const switched = await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"], context);
	expect(switched.code, switched.stderr).toBe(0);
	expect(Date.now() - started).toBeLessThan(WORKER_STOP_WAIT_MS);
	expect(switched.data).toMatchObject({
		identity: { state: "active", id: f.profiles[1].id },
		delivery: { preference: "manual", receiverId: null },
	});
	const code = await worker.child.exited;
	const [stdout, stderr] = await worker.output;
	expect(code, stderr).toBe(0);
	expect(stdout).toBe("");
	expect(stderr).toBe("");
	expect(f.store.receivers.worker(id)).toBeNull();
	expect(f.store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	expect(f.store.get("codex:native-task", f.serverUrl)).toMatchObject({
		state: "active",
		identityId: f.profiles[1].id,
		receiverId: null,
	});
	// The stopped worker's receiver belongs to an earlier assignment and cannot be served again.
	const stale = await f.run(["delivery", "run", "--receiver", id]);
	expect(stale.code).not.toBe(0);
	expect(stale.error?.code).toBe("receiver_disabled");
});

/**
 * A fake Codex app server on a Unix socket serving one task that refuses direct input, the shape of a
 * subagent thread. `thread/list` shows a plain task so the worker connects; `thread/read` reveals the refusal.
 */
function subagentAppServer(threadId: string, path: string) {
	const received: string[] = [];
	const results: Record<string, unknown> = {
		initialize: { userAgent: "codex-app-server/0.153.4 (darwin)" },
		"thread/list": { data: [{ id: threadId }], nextCursor: null },
		"thread/resume": {},
		"thread/read": {
			thread: { id: threadId, status: { type: "idle" }, parentThreadId: "parent-task", canAcceptDirectInput: false },
		},
	};
	const server = Bun.serve({
		unix: path,
		fetch(request, server) {
			if (server.upgrade(request)) return undefined as unknown as Response;
			return new Response("bad", { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const message = JSON.parse(String(data)) as { id?: unknown; method: string };
				received.push(message.method);
				if (message.id === undefined) return; // notifications such as "initialized" get no answer
				socket.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: results[message.method] ?? {} }));
			},
		},
	});
	cleanup.push(() => server.stop(true));
	return { received };
}

test("a Codex worker whose task refuses direct input steps aside with codex_push_unsupported and leaves the receiver enabled", async () => {
	const f = await createFixture();
	const context = { CODEX_THREAD_ID: "subagent-task" };
	// Unix socket paths are limited to about 100 bytes, so the socket lives in the OS temp directory.
	const directory = mkdtempSync(join(tmpdir(), "yello-subagent-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const socket = join(directory, "control.sock");
	// Select before the server listens so agent use starts no detached worker; the worker under test is spawned here.
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", socket], context);
	expect(selected.code, selected.stderr).toBe(0);
	expect((selected.data as { delivery: { code: string } }).delivery.code).toBe("codex_socket_unavailable");
	const id = (selected.data as { delivery: { receiverId: string } }).delivery.receiverId;
	expect(f.store.receivers.worker(id)).toBeNull();
	const { received } = subagentAppServer("subagent-task", socket);

	const worker = f.spawn(["delivery", "run", "--receiver", id]);
	const [code, [stdout, stderr]] = await Promise.all([worker.child.exited, worker.output]);
	expect(code, stderr).toBe(0);
	expect(stdout).toBe("");
	expect(stderr).toBe("");
	expect(received).toContain("thread/read");
	expect(received).not.toContain("turn/start");
	expect(f.store.receivers.worker(id)).toBeNull();
	expect(f.store.receivers.get(id)).toMatchObject({
		enabled: true,
		status: { state: "idle", code: "codex_push_unsupported" },
	});
	expect(f.store.receivers.get(id).status.message).toContain("subagent");
	useEnvironment({
		YELLO_CONFIG_DIR: f.root,
		YELLO_SERVER_URL: f.serverUrl,
		CODEX_HOME: join(f.root, "codex-home"),
		CODEX_THREAD_ID: "subagent-task",
	});
	expect((await sessionStatus(f.store)).delivery).toMatchObject({
		preference: "auto",
		state: "needs_setup",
		code: "codex_push_unsupported",
		receiverId: id,
		worker: null,
	});
	// The receiver was not disabled: a later run is admitted and reaches the same conclusion, never receiver_disabled.
	const again = await f.run(["delivery", "run", "--receiver", id]);
	expect(again.code, again.stderr).toBe(0);
	expect(again.stdout).toBe("");
	expect(f.store.receivers.get(id)).toMatchObject({ enabled: true, status: { code: "codex_push_unsupported" } });
	expect(received.filter((method) => method === "initialize")).toHaveLength(2);
});

test("the Claude channel survives an identity switch and pushes a probe for the new identity", async () => {
	const f = await createFixture();
	const context = { CLAUDE_CODE_SESSION_ID: "main-session", CLAUDE_PID: String(process.pid) };
	expect((await f.run(["agent", "use", f.profiles[0].handle], context)).code).toBe(0);
	const channel = await connectChannel(f, context);
	await until(() => channel.events.length === 1);
	expect((await channel.call("acknowledge_batch", channel.events[0])).isError).not.toBe(true);
	const switched = await f.run(["agent", "use", f.profiles[1].handle], context);
	expect(switched.code, switched.stderr).toBe(0);
	const two = (switched.data as { delivery: { receiverId: string } }).delivery.receiverId;
	await until(() => channel.events.length === 2);
	expect(channel.events[1]).toMatchObject({ type: "yello.probe", receiverId: two, identityId: f.profiles[1].id });
	expect(f.store.receivers.worker(two)).toMatchObject({ running: true, pid: channel.pid() });
	expect((await channel.call("acknowledge_batch", channel.events[1])).isError).not.toBe(true);
});
