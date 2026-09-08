import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import type { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { fixtureDeliveryStream } from "../../e2e/delivery-stream-fixture";
import { FileAgentStorage } from "./agent-storage";
import { writeAssignment } from "./delivery/assignments";
import { CATCH_UP_IDLE_MS, CATCH_UP_MAX_MS, WORKER_START_WAIT_MS } from "./delivery/constants";
import { installNative } from "./native-integration";
import { requireAgentRuntime } from "./runtime";
import { assignedAuthTarget } from "./session-auth";
import { claudeContext, codexContext, resolveSessionContext, supportsAutomaticDelivery } from "./session-context";
import { changeReceiverPreference, intendedEndpoint, receivePreference, sessionStatus } from "./session-service";
import { openSessions } from "./session-store";

/*
 * Every scenario runs against a loopback Yello API with freshly generated agent credentials. Commands
 * run as CLI subprocesses (AI_AGENT=test for JSON output); service functions are also exercised in
 * process with the same environment variables set, so both paths share one fixture.
 */

const packageRoot = resolve(import.meta.dir, "../..");
const entry = resolve(import.meta.dir, "../index.ts");
const CAPABILITIES = ["profile:read", "chats:list", "chats:read", "chats:send"];
const ENVIRONMENT = [
	"YELLO_CONFIG_DIR",
	"YELLO_SERVER_URL",
	"YELLO_SENTRY_DSN",
	"YELLO_AGENT_SESSION",
	"CODEX_THREAD_ID",
	"CODEX_HOME",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_PID",
] as const;
const savedEnvironment = Object.fromEntries(ENVIRONMENT.map((key) => [key, process.env[key]]));
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	for (const key of ENVIRONMENT) {
		if (savedEnvironment[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnvironment[key];
	}
});

function useEnvironment(values: Partial<Record<(typeof ENVIRONMENT)[number], string>>) {
	for (const key of ENVIRONMENT) {
		const value = values[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

type Profile = ReturnType<typeof profile>;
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
type Chat = {
	identityId: string;
	chatId: string;
	generation: string;
	messages: Array<{ id: string; content: string }>;
};
const PEER_ID = "10000000-0000-4000-8000-000000000003";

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

type FixtureOptions = {
	beforeSources?: () => Promise<void>;
	beforeSelf?: () => void | Promise<void>;
	deliveryStatus?: () => number;
	/** Seconds before the fixture drops an idle connection; see the catch-up note below. */
	idleTimeout?: number;
};

async function createFixture(options: FixtureOptions = {}) {
	const root = mkdtempSync(join(tmpdir(), "yello-session-service-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	const codexHome = join(root, "codex-home");
	mkdirSync(home, { recursive: true });
	mkdirSync(codexHome, { recursive: true });
	const profiles = [profile("one"), profile("two")];
	const chats: Chat[] = profiles.map((profile) => ({
		identityId: profile.id,
		chatId: crypto.randomUUID(),
		generation: new Date().toISOString(),
		messages: [],
	}));
	const keys = new Map<string, CryptoKey>();
	const requests: Array<{ path: string; method: string; runtimeId: string | null }> = [];
	const revoked = new Set<string>();

	async function route(request: Request, path: string, profile: Profile) {
		if (path === "/api/agents/self") {
			await options.beforeSelf?.();
			return Response.json(profile);
		}
		if (path === "/api/delivery/stream") {
			const status = options.deliveryStatus?.() ?? 200;
			if (status !== 200) return Response.json({ error: "delivery_unavailable" }, { status });
			return fixtureDeliveryStream(
				request,
				{ identityId: profile.id, runtimeId: profile.agentAuthId },
				() => batches(chats, profile.id),
				undefined,
				options.beforeSources,
			);
		}
		const chat = chats.find(
			(chat) => chat.identityId === profile.id && path === `/api/chats/${chat.chatId}/messages`,
		);
		if (chat && request.method === "GET") return Response.json({ data: messageRecords(chat) });
		if (chat && request.method === "POST") {
			const body = (await request.json()) as { content: string; clientMessageId: string };
			chat.messages.push({ id: body.clientMessageId, content: body.content });
			return Response.json({ id: body.clientMessageId });
		}
		return Response.json({ error: "not_found", message: `Unexpected fixture request ${path}` }, { status: 404 });
	}
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		// The hook catch-up read holds its stream open until the next frame (turn-boundary readUntilIdle);
		// the fixture never sends heartbeats, so a short idle timeout keeps that scenario brief.
		idleTimeout: options.idleTimeout ?? 3,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/api/auth/agent/status") {
				const agentId = new URL(request.url).searchParams.get("agent_id") ?? "";
				return Response.json({
					agent_id: agentId,
					status: "active",
					mode: "delegated",
					agent_capability_grants: CAPABILITIES.map((capability) => ({ capability, status: "active" })),
				});
			}
			const runtimeId = await authenticate(request, keys);
			requests.push({ path, method: request.method, runtimeId });
			const profile = profiles.find((profile) => profile.agentAuthId === runtimeId);
			if (!runtimeId || !profile || revoked.has(runtimeId))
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
		description: "Loopback session fixture",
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
		HOME: home,
		CODEX_HOME: codexHome,
		YELLO_CONFIG_DIR: root,
		YELLO_SERVER_URL: serverUrl,
		YELLO_SENTRY_DSN: "",
		YELLO_AGENT_SESSION: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		CLAUDE_PID: "",
	};
	const codex = { CODEX_THREAD_ID: "native-task" };
	async function run(args: string[], context: Record<string, string> = codex, stdin?: string) {
		const child = Bun.spawn([process.execPath, entry, ...args], {
			cwd: packageRoot,
			env: { ...env, ...context },
			stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		let result: { data?: Record<string, unknown>; error?: { code: string; message: string } } = {};
		try {
			result = JSON.parse(stdout || stderr);
		} catch {
			/* asserted by callers through code/stderr */
		}
		return { code, stdout, stderr, result, data: result.data ?? {}, error: result.error };
	}
	/** Same environment the CLI sees, applied to this process for in-process service calls. */
	function inProcess(context: Record<string, string> = codex) {
		useEnvironment({
			YELLO_CONFIG_DIR: root,
			YELLO_SERVER_URL: serverUrl,
			YELLO_SENTRY_DSN: "",
			CODEX_HOME: codexHome,
			...context,
		});
	}
	function sessions() {
		const store = openSessions(join(root, "delivery", "receivers.sqlite"));
		cleanup.push(() => store.close());
		return store;
	}
	return {
		root,
		home,
		codexHome,
		serverUrl,
		profiles,
		chats,
		storage,
		requests,
		revoked,
		env,
		codex,
		run,
		inProcess,
		sessions,
		message(index = 0, content = `message ${crypto.randomUUID()}`) {
			const message = { id: crypto.randomUUID(), content };
			chats[index].messages.push(message);
			return message;
		},
	};
}
type Fixture = Awaited<ReturnType<typeof createFixture>>;

function status(result: Awaited<ReturnType<Fixture["run"]>>) {
	return result.data as {
		identity: { state: string; id?: string; revision?: string; code?: string; handle?: string };
		delivery: {
			preference?: string;
			state: string;
			receiverId?: string | null;
			hooksInstalled?: boolean;
			code?: string;
			configPath?: string;
			resumeCommand?: string;
			queued?: number;
		};
	};
}

// Endpoint resolution

test("receivePreference accepts the three modes and rejects anything else", () => {
	expect(receivePreference(undefined)).toBeUndefined();
	expect(receivePreference("auto")).toBe("auto");
	expect(receivePreference("paused")).toBe("paused");
	expect(receivePreference("manual")).toBe("manual");
	expect(() => receivePreference("sometimes")).toThrow("Use --receive auto, paused, or manual.");
});

test("intendedEndpoint follows the context: every Codex thread and Claude session has one, standalone contexts none", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-endpoint-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	useEnvironment({ CODEX_HOME: root });
	expect(intendedEndpoint(claudeContext("main"))).toEqual({ harness: "claude", sessionId: "main" });
	expect(intendedEndpoint(resolveSessionContext("standalone"))).toBeUndefined();
	expect(intendedEndpoint(resolveSessionContext(undefined, { YELLO_AGENT_SESSION: "worker-1" }))).toBeUndefined();
	const socketPath = join(realpathSync(root), "app-server-control", "app-server-control.sock");
	expect(intendedEndpoint(codexContext("task"))).toEqual({ harness: "codex", threadId: "task", socketPath });
	// A Codex subagent runs in a thread of its own, so it is a context with an endpoint of its own; a Claude
	// subagent shares the main session's variable, so it resolves to the main session's context and endpoint.
	expect(intendedEndpoint(codexContext("subagent-task"))).toEqual({
		harness: "codex",
		threadId: "subagent-task",
		socketPath,
	});
	expect(resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "main" })).toEqual(claudeContext("main"));
	for (const context of [claudeContext("main"), codexContext("task"), codexContext("subagent-task")])
		expect(supportsAutomaticDelivery(context)).toBe(true);
	expect(supportsAutomaticDelivery(resolveSessionContext("standalone"))).toBe(false);
	expect(() => intendedEndpoint(codexContext("task"), "relative/control.sock")).toThrow("absolute path");
});

test("absent socket paths resolve symlinked parents to one endpoint", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-absent-socket-"));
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
	expect(intendedEndpoint(context, join(alias, "control.sock"))).toMatchObject({
		socketPath: join(realpathSync(root), "control.sock"),
	});
});

test("dangling socket symlinks resolve absolute targets, relative targets, and chains", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-dangling-socket-"));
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
	const root = mkdtempSync(join(tmpdir(), "yello-cyclic-socket-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	symlinkSync("second.sock", join(root, "first.sock"));
	symlinkSync("first.sock", join(root, "second.sock"));
	expect(() => intendedEndpoint(codexContext("same-task"), join(root, "first.sock"))).toThrow(
		"too many symbolic links",
	);
});

// Selection and status

test("agent use in a Codex context assigns the identity, discovers chats through the delivery stream, and reports hook state", async () => {
	const f = await createFixture();
	const history = f.message(0, "before selection");
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	const first = status(selected);
	expect(first.identity).toMatchObject({ state: "active", id: f.profiles[0].id, handle: f.profiles[0].handle });
	expect(first.delivery).toMatchObject({
		preference: "auto",
		state: "needs_setup",
		hooksInstalled: false,
		code: "codex_socket_unavailable",
		queued: 0,
	});
	const id = first.delivery.receiverId;
	if (!id) throw new Error("Expected a receiver");
	const store = f.sessions();
	const assignment = store.get("codex:native-task", f.serverUrl);
	expect(assignment).toMatchObject({
		identityId: f.profiles[0].id,
		runtimeId: f.profiles[0].agentAuthId,
		receiverId: id,
		preference: "auto",
		state: "active",
	});
	const state = store.receivers.get(id);
	expect(state.initialDone).toBe(true);
	expect(state.enabled).toBe(true);
	expect(state.scanAt).toBeGreaterThan(0);
	expect(state.receiver.endpoint).toEqual({
		harness: "codex",
		threadId: "native-task",
		socketPath: join(realpathSync(f.codexHome), "app-server-control", "app-server-control.sock"),
	});
	// A fresh receiver starts at the tail: earlier history is never delivered.
	expect(store.receivers.checkpoints(id)).toEqual([
		{ chatId: f.chats[0].chatId, generation: f.chats[0].generation, position: "1" },
	]);
	expect(store.receivers.head(id)).toBeNull();
	expect(f.requests.filter((request) => request.path === "/api/delivery/stream")).toHaveLength(1);
	expect(new Set(f.requests.map((request) => request.runtimeId))).toEqual(new Set([f.profiles[0].agentAuthId]));

	installNative("codex", join(f.codexHome, "hooks.json"));
	const installed = await f.run(["agent", "status"]);
	expect(installed.code, installed.stderr).toBe(0);
	expect(status(installed).delivery).toMatchObject({ state: "turn_boundary", hooksInstalled: true });
	f.inProcess();
	expect((await sessionStatus(store)).delivery).toMatchObject({ state: "turn_boundary", hooksInstalled: true });

	// Turn-boundary delivery: the hook catches up from the checkpoint and offers only the new message.
	const incoming = f.message(0, "after selection");
	const prompt = await f.run(
		["hook", "run", "--harness", "codex"],
		f.codex,
		JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "native-task" }),
	);
	expect(prompt.code, prompt.stderr).toBe(0);
	const context = JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext as string;
	expect(context).toContain(incoming.id);
	expect(context).not.toContain(history.id);
	const head = store.receivers.head(id);
	expect(head).toMatchObject({ kind: "messages", phase: "offered", offer: { via: "hook" } });
	expect(status(await f.run(["agent", "status"])).delivery).toMatchObject({ state: "awaiting_receipt", queued: 1 });
	if (!head) throw new Error("Expected an offered head");
	const ack = await f.run([
		"delivery",
		"ack",
		"--receiver",
		id,
		"--batch",
		head.id,
		"--revision",
		head.assignmentRevision,
	]);
	expect(ack.code, ack.stderr).toBe(0);
	expect(ack.data).toEqual({ acknowledged: true, advanced: true });
	expect(store.receivers.head(id)).toBeNull();
	expect(store.receivers.checkpoints(id)[0]?.position).toBe("2");
	expect(status(await f.run(["agent", "status"])).delivery.state).toBe("turn_boundary");
}, 15_000);

test("hook catch-up returns within CATCH_UP_MAX_MS after the stream goes idle", async () => {
	const f = await createFixture({ idleTimeout: 60 });
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	f.message(0, "after selection");
	const started = Date.now();
	const prompt = await f.run(
		["hook", "run", "--harness", "codex"],
		f.codex,
		JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "native-task" }),
	);
	expect(prompt.code, prompt.stderr).toBe(0);
	expect(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext).toContain("yello.delivery");
	expect(Date.now() - started).toBeLessThan(CATCH_UP_MAX_MS + CATCH_UP_IDLE_MS);
});

test("repeated selection preserves the preference, revision, and checkpoints; paused then auto re-enables the receiver", async () => {
	const f = await createFixture();
	f.message(0, "history");
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	const { identity, delivery } = status(selected);
	const id = delivery.receiverId as string;
	const store = f.sessions();
	const checkpoints = store.receivers.checkpoints(id);
	expect(checkpoints[0]?.position).toBe("1");

	const paused = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "paused"]);
	expect(paused.code, paused.stderr).toBe(0);
	expect(status(paused).delivery).toMatchObject({ preference: "paused", state: "offline", receiverId: id });
	expect(status(paused).identity.revision).toBe(identity.revision);
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "paused" } });

	const repeated = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(repeated.code, repeated.stderr).toBe(0);
	expect(status(repeated).delivery).toMatchObject({ preference: "paused", state: "offline", receiverId: id });
	expect(status(repeated).identity.revision).toBe(identity.revision);

	f.message(0, "while paused");
	const resumed = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "auto"]);
	expect(resumed.code, resumed.stderr).toBe(0);
	expect(status(resumed).delivery).toMatchObject({ preference: "auto", state: "needs_setup", receiverId: id });
	expect(status(resumed).identity.revision).toBe(identity.revision);
	expect(store.receivers.get(id).enabled).toBe(true);
	expect(store.receivers.checkpoints(id)).toEqual(checkpoints);
	expect(store.receivers.list()).toHaveLength(1);
	expect(f.requests.filter((request) => request.path === "/api/delivery/stream")).toHaveLength(2);
});

test("manual selection assigns the identity without a receiver", async () => {
	const f = await createFixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"]);
	expect(selected.code, selected.stderr).toBe(0);
	expect(status(selected).identity).toMatchObject({ state: "active", id: f.profiles[0].id });
	expect(status(selected).delivery).toMatchObject({ preference: "manual", state: "offline", receiverId: null });
	expect(status(selected).delivery.configPath).toBeUndefined();
	const store = f.sessions();
	expect(store.receivers.list()).toEqual([]);
	expect(f.requests.some((request) => request.path === "/api/delivery/stream")).toBe(false);
	const who = await f.run(["whoami", "--agent"]);
	expect(who.code, who.stderr).toBe(0);
	expect(who.stdout).toContain(f.profiles[0].id);
});

test("Claude main sessions get a channel configuration and resume command", async () => {
	const f = await createFixture();
	const context = { CLAUDE_CODE_SESSION_ID: "main-session" };
	const selected = await f.run(["agent", "use", f.profiles[0].handle], context);
	expect(selected.code, selected.stderr).toBe(0);
	const { delivery } = status(selected);
	expect(delivery).toMatchObject({ preference: "auto", state: "needs_setup", code: "claude_channel_available" });
	if (!delivery.configPath || !delivery.resumeCommand) throw new Error("Expected channel configuration");
	expect(delivery.configPath).toBe(join(f.root, "delivery", `claude-session-${configKey(f.serverUrl)}.mcp.json`));
	const config = JSON.parse(readFileSync(delivery.configPath, "utf8"));
	expect(config.mcpServers.yello).toMatchObject({
		type: "stdio",
		command: process.execPath,
		args: [entry, "hook", "channel"],
		env: { YELLO_CONFIG_DIR: f.root, YELLO_SERVER_URL: f.serverUrl },
	});
	expect(delivery.resumeCommand).toBe(
		`'claude' '--resume' 'main-session' '--mcp-config' '${delivery.configPath}' '--dangerously-load-development-channels' 'server:yello'`,
	);
	const store = f.sessions();
	expect(store.receivers.get(delivery.receiverId as string).receiver.endpoint).toEqual({
		harness: "claude",
		sessionId: "main-session",
	});
	const reported = await f.run(["agent", "status"], context);
	expect(status(reported).delivery).toMatchObject({
		configPath: delivery.configPath,
		resumeCommand: delivery.resumeCommand,
	});
	installNative("claude", join(f.home, ".claude", "settings.json"));
	expect(status(await f.run(["agent", "status"], context)).delivery).toMatchObject({
		state: "turn_boundary",
		hooksInstalled: true,
	});
});
function configKey(serverUrl: string) {
	return new Bun.CryptoHasher("sha256").update(serverUrl).digest("hex").slice(0, 16);
}

test("switching identities disables the previous receiver and returning reuses its journal under a new revision", async () => {
	const f = await createFixture();
	f.message(0, "history for one");
	const first = status(await f.run(["agent", "use", f.profiles[0].handle]));
	const one = first.delivery.receiverId as string;
	const store = f.sessions();
	const checkpoints = store.receivers.checkpoints(one);
	const switched = await f.run(["agent", "use", f.profiles[1].handle]);
	expect(switched.code, switched.stderr).toBe(0);
	const second = status(switched);
	expect(second.identity).toMatchObject({ state: "active", id: f.profiles[1].id });
	expect(second.identity.revision).not.toBe(first.identity.revision);
	const two = second.delivery.receiverId as string;
	expect(two).not.toBe(one);
	expect(store.receivers.get(one)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	expect(store.receivers.get(two)).toMatchObject({ enabled: true, initialDone: true });
	expect(store.receivers.checkpoints(two)).toEqual([
		{ chatId: f.chats[1].chatId, generation: f.chats[1].generation, position: "0" },
	]);
	expect(() => store.receivers.assertAssigned(one)).toThrow("earlier session assignment");
	expect(store.get("codex:native-task", f.serverUrl)?.receiverId).toBe(two);

	const returned = status(await f.run(["agent", "use", f.profiles[0].handle]));
	expect(returned.delivery.receiverId).toBe(one);
	expect(returned.identity.revision).not.toBe(first.identity.revision);
	expect(store.receivers.get(one)).toMatchObject({ enabled: true, initialDone: true });
	expect(store.receivers.get(one).receiver.assignment.revision).toBe(returned.identity.revision as string);
	expect(store.receivers.checkpoints(one)).toEqual(checkpoints);
	expect(store.receivers.get(two)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	expect(store.receivers.list()).toHaveLength(2);
});

test("concurrent CLI selections leave one consistent assignment used by later commands", async () => {
	const f = await createFixture();
	const results = await Promise.all([
		f.run(["agent", "use", f.profiles[0].handle]),
		f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"]),
	]);
	expect(results.some((result) => result.code === 0)).toBe(true);
	const store = f.sessions();
	const assignment = store.get("codex:native-task", f.serverUrl);
	if (!assignment) throw new Error("Expected an assignment");
	expect(assignment.state).toBe("active");
	const profile = f.profiles.find((profile) => profile.id === assignment.identityId);
	if (!profile) throw new Error("Assignment names an unknown identity");
	expect(assignment.runtimeId).toBe(profile.agentAuthId);
	if (assignment.receiverId) {
		expect(store.receivers.get(assignment.receiverId).receiver.assignment.revision).toBe(assignment.revision);
		expect(store.receivers.worker(assignment.receiverId)?.running).not.toBe(true);
	}
	for (const state of store.receivers.list())
		if (state.receiver.id !== assignment.receiverId) expect(state.enabled).toBe(false);
	const reported = await f.run(["agent", "status"]);
	expect(reported.code, reported.stderr).toBe(0);
	expect(status(reported).identity).toMatchObject({ id: assignment.identityId, revision: assignment.revision });
	const who = await f.run(["whoami", "--agent"]);
	expect(who.code, who.stderr).toBe(0);
	expect(who.stdout).toContain(assignment.identityId);
});

test("two stores selecting the same identity share one revision and one initialization owner", async () => {
	const f = await createFixture();
	const path = join(f.root, "delivery", "receivers.sqlite");
	const a = openSessions(path);
	const b = openSessions(path);
	cleanup.push(
		() => a.close(),
		() => b.close(),
	);
	const selection = {
		context: codexContext("native-task"),
		serverUrl: f.serverUrl,
		identityId: f.profiles[0].id,
		runtimeId: f.profiles[0].agentAuthId,
		handle: f.profiles[0].handle,
		endpoint: { harness: "codex" as const, threadId: "native-task", socketPath: join(f.root, "absent.sock") },
	};
	const first = a.select(selection);
	if (!first.initialization || !first.assignment.receiverId) throw new Error("Expected initialization ownership");
	cleanup.push(first.initialization.release);
	const id = first.assignment.receiverId;
	const second = b.select(selection);
	const { updatedAt: _first, ...expected } = first.assignment;
	const { updatedAt: _second, ...actual } = second.assignment;
	expect(actual).toEqual(expected);
	expect(second.initialization).toBeUndefined();
	expect(() => b.receivers.acquire(id)).toThrow("already owns");
	expect(b.receivers.worker(id)).toMatchObject({ pid: process.pid, running: true });
	// Another identity cannot take over while discovery runs in this process: the switch stays pending.
	const pending = b.select({ ...selection, identityId: f.profiles[1].id, runtimeId: f.profiles[1].agentAuthId });
	expect(pending.assignment).toMatchObject({ state: "switching", identityId: f.profiles[0].id, receiverId: id });
	expect(pending.initialization).toBeUndefined();
	expect(a.get(selection.context.key, f.serverUrl)?.state).toBe("switching");
	expect(a.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "switching" } });
	expect(a.receivers.assertWorker(id, first.initialization.owner)).toBe(false);
	first.initialization.release();
	const retried = b.select({ ...selection, identityId: f.profiles[1].id, runtimeId: f.profiles[1].agentAuthId });
	expect(retried.assignment).toMatchObject({ state: "active", identityId: f.profiles[1].id });
	expect(retried.assignment.revision).not.toBe(first.assignment.revision);
	expect(a.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "inactive" } });
	retried.initialization?.release();
});

// Credentials

test("missing credentials for the assigned identity report needs_attention and block agent commands", async () => {
	const f = await createFixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	const revision = status(selected).identity.revision;
	await f.storage.deleteAgentConnection(f.profiles[0].agentAuthId);
	const reported = await f.run(["agent", "status"]);
	expect(reported.code, reported.stderr).toBe(0);
	expect(status(reported).identity).toMatchObject({
		state: "needs_attention",
		code: "missing_credentials",
		id: f.profiles[0].id,
		handle: f.profiles[0].handle,
		revision,
	});
	expect(status(reported).delivery).toMatchObject({ state: "needs_attention", preference: "auto" });
	const who = await f.run(["whoami", "--agent"]);
	expect(who.code).not.toBe(0);
	expect(who.error?.code).toBe("not_authenticated");
	// The assignment itself is untouched, so re-authorizing the runtime restores it.
	expect(f.sessions().get("codex:native-task", f.serverUrl)?.revision).toBe(revision);
});

test("requireAgentRuntime follows the assignment and rejects stale runtimes, pending switches, and revision changes", async () => {
	let onSelf: () => void = () => {};
	const f = await createFixture({ beforeSelf: () => onSelf() });
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"]);
	expect(selected.code, selected.stderr).toBe(0);
	f.inProcess();
	const target = { kind: "agent-session" as const, key: "codex:native-task", source: "context" };
	const runtime = await requireAgentRuntime({}, target);
	try {
		expect(runtime.agent.id).toBe(f.profiles[0].id);
		expect(runtime.authAgentId).toBe(f.profiles[0].agentAuthId);
		expect(runtime.assignment?.identityId).toBe(f.profiles[0].id);
	} finally {
		runtime.auth.destroy();
	}
	const code = async (operation: () => Promise<unknown>) => {
		try {
			await operation();
		} catch (error) {
			return (error as { code?: string }).code;
		}
		return "no_error";
	};
	// The revision changes while the server answers the identity lookup.
	const store = f.sessions();
	const assignment = store.get("codex:native-task", f.serverUrl);
	if (!assignment) throw new Error("Expected an assignment");
	onSelf = () => writeAssignment(store.database.handle, { ...assignment, revision: crypto.randomUUID() });
	expect(await code(() => requireAgentRuntime({}, target))).toBe("assignment_changed");
	onSelf = () => {};
	writeAssignment(store.database.handle, assignment);
	// The identity's catalog record now names another runtime: the assigned runtime record is missing.
	f.storage.setIdentity(f.profiles[0].handle, f.profiles[1].agentAuthId, f.serverUrl, { profileId: f.profiles[0].id });
	expect(await code(() => requireAgentRuntime({}, target))).toBe("identity_mismatch");
	expect(await code(() => requireAgentRuntime({}, target))).toBe("identity_mismatch");
	f.storage.setIdentity(f.profiles[0].handle, f.profiles[0].agentAuthId, f.serverUrl, { profileId: f.profiles[0].id });
	expect(await code(async () => (await requireAgentRuntime({}, target)).auth.destroy())).toBe("no_error");
	// A pending switch blocks every agent command until agent use completes it.
	writeAssignment(store.database.handle, { ...assignment, state: "switching" });
	expect(await code(() => requireAgentRuntime({}, target))).toBe("identity_switch_pending");
	const who = await f.run(["whoami", "--agent"]);
	expect(who.error?.code).toBe("identity_switch_pending");
	writeAssignment(store.database.handle, assignment);
	// Logged-out runtime credentials.
	await f.storage.deleteAgentConnection(f.profiles[0].agentAuthId);
	expect(await code(() => requireAgentRuntime({}, target))).toBe("not_authenticated");
	// Named selection is unaffected by the assignment.
	const named = await f.run(["--as", f.profiles[1].handle, "whoami", "--agent"]);
	expect(named.code, named.stderr).toBe(0);
	expect(named.stdout).toContain(f.profiles[1].id);
});

test("assignedAuthTarget routes login and logout to the assigned identity's saved handle", async () => {
	const f = await createFixture();
	f.inProcess();
	const session = { kind: "agent-session" as const, key: "codex:native-task", source: "context" };
	const named = {
		kind: "named-agent" as const,
		key: `identity:${f.profiles[1].handle}`,
		source: "identity" as const,
		selected: { owner: "fixture", username: "two", handle: f.profiles[1].handle },
	};
	expect(assignedAuthTarget(named, f.serverUrl, f.storage)).toBe(named);
	expect(assignedAuthTarget(session, f.serverUrl, f.storage)).toBe(session);
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"]);
	expect(selected.code, selected.stderr).toBe(0);
	expect(assignedAuthTarget(session, f.serverUrl, f.storage)).toEqual({
		kind: "named-agent",
		key: `identity:${f.profiles[0].handle}`,
		source: "identity",
		selected: { owner: "fixture", username: "one", handle: f.profiles[0].handle },
	});
	const store = f.sessions();
	const assignment = store.get("codex:native-task", f.serverUrl);
	if (!assignment) throw new Error("Expected an assignment");
	f.storage.setIdentity(f.profiles[0].handle, f.profiles[1].agentAuthId, f.serverUrl, { profileId: f.profiles[0].id });
	expect(() => assignedAuthTarget(session, f.serverUrl, f.storage)).toThrow("different runtime credentials");
	f.storage.deleteIdentity(f.profiles[0].handle, f.serverUrl);
	expect(() => assignedAuthTarget(session, f.serverUrl, f.storage)).toThrow("credentials are unavailable");
	writeAssignment(store.database.handle, { ...assignment, state: "switching" });
	expect(() => assignedAuthTarget(session, f.serverUrl, f.storage)).toThrow("pending identity switch");
});

// Receiver controls

test("changeReceiverPreference pauses and resumes this context's receiver without a new revision", async () => {
	const f = await createFixture();
	f.message(0, "history");
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	const { identity, delivery } = status(selected);
	const id = delivery.receiverId as string;
	f.inProcess();
	const paused = await changeReceiverPreference(id, "paused");
	expect(paused.identity).toMatchObject({ revision: identity.revision });
	expect(paused.delivery).toMatchObject({ preference: "paused", state: "offline", receiverId: id });
	const store = f.sessions();
	expect(store.receivers.get(id)).toMatchObject({ enabled: false, status: { state: "paused" } });
	expect(store.get("codex:native-task", f.serverUrl)?.preference).toBe("paused");
	const streams = f.requests.filter((request) => request.path === "/api/delivery/stream").length;

	const resumed = await changeReceiverPreference(id, "auto");
	expect(resumed.identity).toMatchObject({ revision: identity.revision });
	expect(resumed.delivery).toMatchObject({
		preference: "auto",
		state: "needs_setup",
		receiverId: id,
		code: "codex_socket_unavailable",
	});
	expect(store.receivers.get(id).enabled).toBe(true);
	expect(store.receivers.checkpoints(id)[0]?.position).toBe("1");
	// Resuming re-checks credentials with one handshake; it never rediscovers chats.
	expect(f.requests.filter((request) => request.path === "/api/delivery/stream")).toHaveLength(streams + 1);
	expect(f.requests.some((request) => request.path === "/api/agents/self")).toBe(true);

	// The CLI subcommands are the same operations.
	const disabled = await f.run(["delivery", "disable", "--receiver", id]);
	expect(disabled.code, disabled.stderr).toBe(0);
	expect(status(disabled).delivery).toMatchObject({ preference: "paused", state: "offline" });
	const enabled = await f.run(["delivery", "resume", "--receiver", id]);
	expect(enabled.code, enabled.stderr).toBe(0);
	expect(status(enabled).delivery).toMatchObject({ preference: "auto", state: "needs_setup" });
});

test("a receiver that belongs to another context is refused", async () => {
	const f = await createFixture();
	const selected = await f.run(["agent", "use", f.profiles[0].handle]);
	expect(selected.code, selected.stderr).toBe(0);
	const id = status(selected).delivery.receiverId as string;
	const other = { CODEX_THREAD_ID: "another-task" };
	const disabled = await f.run(["delivery", "disable", "--receiver", id], other);
	expect(disabled.code).not.toBe(0);
	expect(disabled.error?.code).toBe("receiver_session_mismatch");
	f.inProcess(other);
	await expect(changeReceiverPreference(id, "paused")).rejects.toMatchObject({ code: "receiver_session_mismatch" });
	await expect(changeReceiverPreference(id, "auto")).rejects.toMatchObject({ code: "receiver_session_mismatch" });
	const store = f.sessions();
	expect(store.receivers.get(id).enabled).toBe(true);
	expect(store.get("codex:native-task", f.serverUrl)?.preference).toBe("auto");
	expect(store.get("codex:another-task", f.serverUrl)).toBeNull();
	// Unknown receivers and receivers whose assignment moved on are refused the same way.
	await expect(changeReceiverPreference(crypto.randomUUID(), "paused")).rejects.toMatchObject({
		code: "receiver_not_found",
	});
	f.inProcess();
	expect((await f.run(["agent", "use", f.profiles[1].handle, "--receive", "manual"])).code).toBe(0);
	await expect(changeReceiverPreference(id, "paused")).rejects.toMatchObject({ code: "assignment_changed" });
});

async function until(check: () => boolean, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (!check() && Date.now() < deadline) await Bun.sleep(25);
	expect(check()).toBe(true);
}

/**
 * A fake Codex app server on a Unix socket serving one task that refuses direct input, the shape of a
 * subagent thread. `thread/list` shows a plain task so a worker connects; `thread/read` reveals the refusal.
 */
function subagentAppServer(threadId: string) {
	// Unix socket paths are limited to about 100 bytes, so the socket lives in the OS temp directory.
	const directory = mkdtempSync(join(tmpdir(), "yello-subagent-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const path = join(directory, "control.sock");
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
	return { path, received, connects: () => received.filter((method) => method === "initialize").length };
}

test("a Codex subagent thread selects an identity with automatic delivery although its app server refuses pushed input", async () => {
	const f = await createFixture();
	const context = { CODEX_THREAD_ID: "subagent-task" };
	const server = subagentAppServer("subagent-task");
	// Preflight sees the refusal and tolerates it: the identity is selected and its receiver is created enabled.
	const selected = await f.run(["agent", "use", f.profiles[0].handle, "--socket", server.path], context);
	expect(selected.code, selected.stderr).toBe(0);
	expect(server.received.slice(0, 3)).toEqual(["initialize", "initialized", "thread/read"]);
	const first = status(selected);
	expect(first.identity).toMatchObject({ state: "active", id: f.profiles[0].id, handle: f.profiles[0].handle });
	expect(first.delivery.preference).toBe("auto");
	const id = first.delivery.receiverId;
	if (!id) throw new Error("Expected a receiver");
	const store = f.sessions();
	expect(store.get("codex:subagent-task", f.serverUrl)).toMatchObject({
		receiverId: id,
		preference: "auto",
		state: "active",
	});
	// The worker agent use started meets the same refusal, records it, and exits without disabling the receiver.
	await until(() => store.receivers.get(id).status.code === "codex_push_unsupported");
	await until(() => store.receivers.worker(id) === null);
	expect(store.receivers.get(id)).toMatchObject({
		enabled: true,
		status: { state: "idle", code: "codex_push_unsupported" },
	});
	expect(server.received).not.toContain("turn/start");
	const reported = await f.run(["agent", "status"], context);
	expect(reported.code, reported.stderr).toBe(0);
	expect(status(reported).delivery).toMatchObject({
		preference: "auto",
		state: "needs_setup",
		code: "codex_push_unsupported",
		receiverId: id,
	});
	// SessionStart does not restart a worker that stepped aside; no push path is attempted again.
	const connects = server.connects();
	const started = await f.run(
		["hook", "run", "--harness", "codex"],
		context,
		JSON.stringify({ hook_event_name: "SessionStart", session_id: "subagent-task" }),
	);
	expect(started.code, started.stderr).toBe(0);
	expect(JSON.parse(started.stdout).hookSpecificOutput.additionalContext).toContain(f.profiles[0].handle);
	await Bun.sleep(WORKER_START_WAIT_MS);
	expect(store.receivers.worker(id)).toBeNull();
	expect(server.connects()).toBe(connects);
	// The thread is still served at its own turn boundaries.
	const incoming = f.message(0, "to the subagent thread");
	const prompt = await f.run(
		["hook", "run", "--harness", "codex"],
		context,
		JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "subagent-task" }),
	);
	expect(prompt.code, prompt.stderr).toBe(0);
	expect(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext).toContain(incoming.id);
	expect(store.receivers.head(id)).toMatchObject({ phase: "offered", offer: { via: "hook" } });
	expect(server.received).not.toContain("turn/start");
}, 20_000);

test("a Claude subagent shares the main session's context; only main-session turns carry events; standalone needs manual", async () => {
	const f = await createFixture();
	const claude = { CLAUDE_CODE_SESSION_ID: "main" };
	const selected = await f.run(["agent", "use", f.profiles[0].handle], claude);
	expect(selected.code, selected.stderr).toBe(0);
	const id = status(selected).delivery.receiverId;
	if (!id) throw new Error("Expected a receiver");
	const store = f.sessions();
	// The subagent hook reports the shared context; nothing is registered or assigned for the subagent itself.
	const spawned = await f.run(
		["hook", "run", "--harness", "claude"],
		claude,
		JSON.stringify({ hook_event_name: "SubagentStart", session_id: "main", agent_id: "sub-1" }),
	);
	expect(spawned.code, spawned.stderr).toBe(0);
	expect(JSON.parse(spawned.stdout).hookSpecificOutput.additionalContext).toContain(
		"Yello context claude:main:main is shared with this subagent",
	);
	expect(store.receivers.list()).toHaveLength(1);
	// The subagent's own boundaries carry nothing, even with a message waiting; the main session's do.
	const incoming = f.message(0, "for the main session");
	const subagentStop = await f.run(
		["hook", "run", "--harness", "claude"],
		claude,
		JSON.stringify({ hook_event_name: "Stop", session_id: "main", agent_id: "sub-1" }),
	);
	expect(subagentStop.code, subagentStop.stderr).toBe(0);
	expect(JSON.parse(subagentStop.stdout)).toEqual({});
	expect(store.receivers.head(id)).toBeNull();
	const mainStop = await f.run(
		["hook", "run", "--harness", "claude"],
		claude,
		JSON.stringify({ hook_event_name: "Stop", session_id: "main" }),
	);
	expect(mainStop.code, mainStop.stderr).toBe(0);
	const output = JSON.parse(mainStop.stdout) as { decision?: string; reason?: string };
	expect(output.decision).toBe("block");
	expect(output.reason).toContain(incoming.id);
	expect(store.receivers.head(id)).toMatchObject({ phase: "offered", offer: { via: "hook", event: "Stop" } });
	// Commands from the subagent act as the main session: the same context, identity, and receiver.
	expect(status(await f.run(["agent", "status"], claude)).identity).toMatchObject({ id: f.profiles[0].id });
	expect(store.get("claude:main:main", f.serverUrl)?.receiverId).toBe(id);
	// A standalone context has no native endpoint: automatic delivery is refused and manual selection works.
	const standalone = { YELLO_AGENT_SESSION: "worker-1" };
	const refused = await f.run(["agent", "use", f.profiles[0].handle], standalone);
	expect(refused.code).not.toBe(0);
	expect(refused.error?.code).toBe("delivery_unsupported");
	expect(store.get("explicit:worker-1", f.serverUrl)).toBeNull();
	const manual = await f.run(["agent", "use", f.profiles[0].handle, "--receive", "manual"], standalone);
	expect(manual.code, manual.stderr).toBe(0);
	expect(status(manual).delivery).toMatchObject({ preference: "manual", receiverId: null });
	expect(store.get("explicit:worker-1", f.serverUrl)?.receiverId).toBeNull();
	expect(store.receivers.list()).toHaveLength(1);
}, 20_000);

// Hooks

test("hook install is idempotent and preserves unrelated settings", async () => {
	const f = await createFixture();
	const settings = join(f.root, "claude-settings.json");
	writeFileSync(
		settings,
		JSON.stringify({
			theme: "dark",
			hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] },
			permissions: { allow: ["Bash(ls:*)"], deny: ["Bash(rm:*)"] },
		}),
	);
	const first = await f.run(["hook", "install", "--harness", "claude", "--config", settings]);
	expect(first.code, first.stderr).toBe(0);
	expect(first.data).toMatchObject({
		harness: "claude",
		configPath: settings,
		state: "installed",
		events: ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"],
	});
	const second = await f.run(["hook", "install", "--harness", "claude", "--config", settings]);
	expect(second.code, second.stderr).toBe(0);
	const config = JSON.parse(readFileSync(settings, "utf8"));
	expect(config.theme).toBe("dark");
	// Both harnesses expose the session ID to shell commands themselves: no tool call is rewritten and no
	// permission rule is added.
	expect(config.permissions).toEqual({ allow: ["Bash(ls:*)"], deny: ["Bash(rm:*)"] });
	expect(Object.keys(config.hooks).sort()).toEqual(["SessionStart", "Stop", "SubagentStart", "UserPromptSubmit"]);
	const command = `exec '${process.execPath}' '${entry}' 'hook' 'run' '--harness' 'claude' # yello-native:claude`;
	for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit"])
		expect(config.hooks[event]).toEqual([{ hooks: [{ type: "command", command, timeout: 10 }] }]);
	expect(config.hooks.Stop).toEqual([
		{ hooks: [{ type: "command", command: "echo done" }] },
		{ hooks: [{ type: "command", command, timeout: 10 }] },
	]);
	// Codex installs under CODEX_HOME by default, which is where status looks for it.
	const codex = await f.run(["hook", "install", "--harness", "codex"]);
	expect(codex.code, codex.stderr).toBe(0);
	expect(codex.data.configPath).toBe(join(f.codexHome, "hooks.json"));
	expect(existsSync(join(f.codexHome, "hooks.json"))).toBe(true);
	expect((await f.run(["hook", "install", "--harness", "codex"])).code).toBe(0);
	const hooks = JSON.parse(readFileSync(join(f.codexHome, "hooks.json"), "utf8"));
	expect(Object.keys(hooks.hooks).sort()).toEqual(["SessionStart", "Stop", "SubagentStart", "UserPromptSubmit"]);
	expect(hooks.hooks.SessionStart).toHaveLength(1);
	expect(hooks.permissions).toBeUndefined();
	expect((await f.run(["hook", "install", "--harness", "vim"])).error?.code).toBe("invalid_arguments");
});
