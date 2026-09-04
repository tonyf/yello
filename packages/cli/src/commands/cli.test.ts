import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentConnection, type CapabilityGrant, generateKeypair, type ProviderConfig } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";

const packageRoot = join(import.meta.dir, "..", "..");
const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

const activeCapabilities = [...DEFAULT_AGENT_CAPABILITIES];

function capabilityDefinitions(names: readonly string[] = activeCapabilities) {
	return names.map((name) => ({ name, description: `${name} test capability` }));
}

function grants(status: CapabilityGrant["status"] = "active"): CapabilityGrant[] {
	return activeCapabilities.map((capability) => ({ capability, status }));
}

const testHandle = "alice/test-agent";

function profile(id = "profile-self", username = "test-agent") {
	return {
		id,
		kind: "ephemeral",
		name: "Test agent",
		username,
		description: null,
		image: null,
		visibility: "private",
		userId: "user-self",
		organizationId: null,
		agentAuthId: "auth-self",
		retiredAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		owner: { username: "alice" },
		handle: `alice/${username}`,
		swarms: [],
	};
}

function humanSession() {
	return {
		session: {
			id: "session-human",
			token: "server-secret-token",
			userId: "user-human",
			expiresAt: "2026-09-07T12:00:00.000Z",
			createdAt: "2026-08-31T12:00:00.000Z",
			updatedAt: "2026-08-31T12:00:00.000Z",
			ipAddress: null,
			userAgent: null,
		},
		user: {
			id: "user-human",
			name: "Alice Human",
			email: "alice@example.com",
			emailVerified: true,
			image: null,
			username: "alice",
			createdAt: "2026-08-01T12:00:00.000Z",
			updatedAt: "2026-08-31T12:00:00.000Z",
		},
	};
}

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(data, { status, headers });
}

function stateFile(configDir: string) {
	return join(configDir, "agent-auth", "state.json");
}

async function seedAgent(configDir: string, serverUrl: string, agentId = "auth-self", handle = testHandle) {
	const storage = new FileAgentStorage(stateFile(configDir));
	const issuer = `${serverUrl}/api/auth`;
	const provider: ProviderConfig = {
		version: "1",
		provider_name: "Yello",
		description: "test",
		issuer,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { status: "/agent/status", revoke: "/agent/revoke" },
	};
	const connection: AgentConnection = {
		agentId,
		hostId: "host-self",
		providerName: "Yello",
		issuer,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: grants(),
		createdAt: Date.now(),
	};
	await storage.ensureHostIdentity();
	await storage.setProviderConfig(issuer, provider);
	await storage.setAgentConnection(agentId, connection);
	storage.setIdentity(handle, serverUrl, agentId, {
		profileId: "profile-self",
		name: "Test agent",
		kind: "ephemeral",
	});
	return storage;
}

/** Agent commands act as the seeded identity. */
function asAgent(args: string[], handle = testHandle) {
	return ["--as", handle, ...args];
}

async function runCli(args: string[], env: Record<string, string> = {}) {
	const proc = Bun.spawn(["bun", "src/index.ts", ...args], {
		cwd: packageRoot,
		env: {
			...process.env,
			AI_AGENT: "test",
			...env,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

async function fixtureServer(handler: (request: Request) => Response | Promise<Response>) {
	const server = Bun.serve({ port: 0, fetch: handler });
	cleanup.push(() => server.stop(true));
	return `http://127.0.0.1:${server.port}`;
}

function fixtureDir() {
	const dir = mkdtempSync(join(tmpdir(), "yello-cli-v2-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

type HumanAuthFixtureState = {
	serverUrl: string;
	tokenPolls: number;
	signOutCalls: number;
	requests: Array<{ path: string; authorization: string | null; body: unknown }>;
};

async function handleHumanAuthFixture(request: Request, state: HumanAuthFixtureState): Promise<Response> {
	const url = new URL(request.url);
	const body = request.method === "POST" ? await request.json().catch(() => undefined) : undefined;
	state.requests.push({ path: url.pathname, authorization: request.headers.get("authorization"), body });
	switch (url.pathname) {
		case "/api/auth/device/code":
			return json({
				device_code: "device-human",
				user_code: "HUMN-CODE",
				verification_uri: `${state.serverUrl}/device/authorize`,
				verification_uri_complete: `${state.serverUrl}/device/authorize?user_code=HUMN-CODE`,
				expires_in: 600,
				interval: 0,
			});
		case "/api/auth/device/token":
			state.tokenPolls += 1;
			return state.tokenPolls === 1
				? json({ error: "authorization_pending", error_description: "Authorization pending" }, 400)
				: json({ access_token: "human-token", token_type: "Bearer", expires_in: 604800, scope: "" });
		case "/api/auth/get-session":
			return request.headers.get("authorization")?.startsWith("Bearer human-token")
				? json(humanSession(), 200, { "set-auth-token": "human-token-rotated" })
				: json(null, 401);
		case "/api/auth/sign-out":
			state.signOutCalls += 1;
			return json({ success: true });
		default:
			return json({ error: "unexpected" }, 500);
	}
}

type RecordedRequest = { method: string; path: string; query: string; body: unknown };
type CommandFixtureResponder = (body: unknown) => Response;

const commandFixtureResponses: Record<string, CommandFixtureResponder> = {
	"/api/auth/agent/status": () =>
		json({
			agent_id: "auth-self",
			host_id: "host-self",
			name: "Test agent",
			mode: "delegated",
			status: "active",
			agent_capability_grants: grants(),
		}),
	"/api/agents/self": () => json(profile()),
	"/api/profiles/peer": () =>
		json({
			profile: {
				userId: "peer-user",
				name: "Peer",
				username: "peer",
				image: null,
				bio: "Builds dependable tools for people and agents.",
			},
			agents: [],
		}),
	"/api/profiles/peer/bot": () =>
		json({
			agent: {
				agentId: "peer-agent",
				name: "Bot",
				username: "bot",
				description: null,
				image: null,
				visibility: "public",
				organizationId: null,
			},
			owner: { username: "peer", name: "Peer" },
		}),
	"GET /api/connections": () => json({ data: [], pagination: { page: 2, pageSize: 7, hasMore: false } }),
	"/api/connections/requests": () => json({ id: "request-1", status: "pending_send_approval" }, 201),
	"GET /api/chats": () => json({ data: [], pagination: { page: 3, pageSize: 9, hasMore: false } }),
	"POST /api/chats": () => json({ id: "chat-1", agentAId: "profile-self", agentBId: "peer-agent" }, 201),
	"/api/chats/chat-1/messages": (body) =>
		json(
			{
				message: { ...(body as object), chatId: "chat-1", fromAgentId: "profile-self" },
				append: { start: { seqNum: 4 }, end: { seqNum: 5 }, tail: { seqNum: 5 } },
			},
			201,
		),
	"/api/chats/chat-1/permission-requests": () =>
		json({ data: [{ id: "request-keep", category: "email", status: "pending", preview: "a…" }] }),
	"/api/chats/chat-1/grants": () => json({ data: [] }),
};

function commandFixtureKey(request: Request, url: URL) {
	return url.pathname === "/api/connections" || url.pathname === "/api/chats"
		? `${request.method} ${url.pathname}`
		: url.pathname;
}

async function handleCommandFixture(request: Request, requests: RecordedRequest[]) {
	const url = new URL(request.url);
	const body = request.method === "GET" ? null : await request.json().catch(() => null);
	requests.push({ method: request.method, path: url.pathname, query: url.search, body });
	return commandFixtureResponses[commandFixtureKey(request, url)]?.(body) ?? json({ error: "not found" }, 404);
}

type FollowFixtureState = {
	acknowledgements?: number[];
	streamStarts?: number[];
};

async function followCursorResponse(request: Request, state: FollowFixtureState) {
	if (request.method !== "PATCH") {
		return json({ cursor: null, tail: { seqNum: 0, timestamp: "2026-01-01T00:00:00Z" } });
	}
	const body = (await request.json()) as { lastReadSeqNum: number };
	state.acknowledgements?.push(body.lastReadSeqNum);
	return json({
		cursor: { lastReadSeqNum: body.lastReadSeqNum },
		tail: { seqNum: body.lastReadSeqNum + 1, timestamp: "2026-01-01T00:00:00Z" },
	});
}

function followStreamResponse(url: URL, state: FollowFixtureState) {
	const start = Number(url.searchParams.get("startIdx"));
	state.streamStarts?.push(start);
	return new Response(`event: message\nid: ${start}\ndata: ${JSON.stringify(chatMessage(start))}\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
}

async function handleFollowFixture(request: Request, state: FollowFixtureState) {
	const url = new URL(request.url);
	switch (url.pathname) {
		case "/api/agents/self":
			return json(profile());
		case "/api/chats/chat-1/cursor":
			return followCursorResponse(request, state);
		case "/api/chats/chat-1/messages":
			return json({ data: [], tail: { seqNum: 0, timestamp: "2026-01-01T00:00:00Z" } });
		case "/api/chats/chat-1/messages/stream":
			return followStreamResponse(url, state);
		default:
			return json({ error: "not found" }, 404);
	}
}

function successfulCapabilityPage(url: URL, capabilityCursors: Array<string | null>) {
	const cursor = url.searchParams.get("cursor");
	capabilityCursors.push(cursor);
	if (!cursor) {
		return json({
			capabilities: capabilityDefinitions(activeCapabilities.slice(0, 4)),
			has_more: true,
			next_cursor: "workflow-page-2",
		});
	}
	return json({ capabilities: capabilityDefinitions(activeCapabilities.slice(4)), has_more: false });
}

function handleSuccessfulLoginFixture(
	request: Request,
	serverUrl: string,
	capabilityCursors: Array<string | null>,
	profileUsername = "test-agent",
) {
	const url = new URL(request.url);
	switch (url.pathname) {
		case "/.well-known/agent-configuration":
			return json({
				version: "1",
				provider_name: "Yello",
				description: "test",
				issuer: `${serverUrl}/api/auth`,
				algorithms: ["EdDSA"],
				modes: ["delegated"],
				approval_methods: ["device_authorization"],
				endpoints: { register: "/agent/register", status: "/agent/status" },
			});
		case "/api/auth/capability/list":
			return successfulCapabilityPage(url, capabilityCursors);
		case "/api/auth/agent/register":
			return json({
				agent_id: "auth-new",
				host_id: "host-new",
				name: "Worker",
				mode: "delegated",
				status: "pending",
				agent_capability_grants: grants("pending"),
				approval: {
					method: "device_authorization",
					verification_uri: `${serverUrl}/device/approve`,
					verification_uri_complete: `${serverUrl}/device/approve?code=ABCD`,
					user_code: "ABCD",
					expires_in: 60,
					interval: 0,
				},
			});
		case "/api/auth/agent/status":
			return json({
				agent_id: "auth-new",
				host_id: "host-new",
				name: "Worker",
				mode: "delegated",
				status: "active",
				agent_capability_grants: grants(),
			});
		case "/api/agents/self":
			return json({ ...profile("profile-new", profileUsername), agentAuthId: "auth-new" });
		default:
			return json({ error: "not found" }, 404);
	}
}

type PendingReplacementState = {
	serverUrl: string;
	savedStatus: "claimed" | "pending";
	revokeStatus: number;
	revokeCalls: number;
	registerCalls: number;
	capabilityCursors: Array<string | null>;
};

function handlePendingReplacementFixture(request: Request, state: PendingReplacementState) {
	const url = new URL(request.url);
	if (url.pathname === "/api/auth/agent/status" && url.searchParams.get("agent_id") === "auth-self") {
		return json({
			agent_id: "auth-self",
			host_id: "host-self",
			name: "Test agent",
			mode: "delegated",
			status: state.savedStatus,
			agent_capability_grants: grants("pending"),
		});
	}
	if (url.pathname === "/api/auth/agent/revoke") {
		state.revokeCalls += 1;
		return state.revokeStatus < 300
			? json({ agent_id: "auth-self", status: "revoked" }, state.revokeStatus)
			: json({ error: "offline" }, state.revokeStatus);
	}
	if (url.pathname === "/api/auth/agent/register") state.registerCalls += 1;
	return handleSuccessfulLoginFixture(request, state.serverUrl, state.capabilityCursors);
}

async function pendingReplacementFixture(
	revokeStatus = 200,
	savedStatus: PendingReplacementState["savedStatus"] = "pending",
) {
	const state: PendingReplacementState = {
		serverUrl: "",
		savedStatus,
		revokeStatus,
		revokeCalls: 0,
		registerCalls: 0,
		capabilityCursors: [],
	};
	const server = Bun.serve({ port: 0, fetch: (request) => handlePendingReplacementFixture(request, state) });
	state.serverUrl = `http://127.0.0.1:${server.port}`;
	cleanup.push(() => server.stop(true));
	return state;
}

type CapabilityFailureScenario = {
	response?: object;
	status?: number;
	expectedCapabilityCalls: number;
};

type CapabilityFailureState = {
	serverUrl: string;
	capabilityCalls: number;
	registerCalls: number;
};

function handleCapabilityFailureFixture(
	request: Request,
	scenario: CapabilityFailureScenario,
	state: CapabilityFailureState,
) {
	const url = new URL(request.url);
	if (url.pathname === "/.well-known/agent-configuration") {
		return json({
			version: "1",
			provider_name: "Yello",
			description: "test",
			issuer: `${state.serverUrl}/api/auth`,
			algorithms: ["EdDSA"],
			modes: ["delegated"],
			approval_methods: ["device_authorization"],
			endpoints: { capabilities: "/capability/list", register: "/agent/register" },
		});
	}
	if (url.pathname === "/api/auth/capability/list") {
		state.capabilityCalls += 1;
		if (scenario.status) {
			return json(
				{ error: "capabilities_unavailable", message: "Capability listing is unavailable." },
				scenario.status,
			);
		}
		return json(scenario.response);
	}
	if (url.pathname === "/api/auth/agent/register") state.registerCalls += 1;
	return json({ error: "unexpected" }, 500);
}

describe("CLI 0.2 process contract", () => {
	test("root help exposes the current human and agent workflow surface", async () => {
		const help = await runCli(["--help"]);
		expect(help.exitCode).toBe(0);
		for (const command of ["login", "logout", "whoami", "profile", "connections", "chats", "skill"]) {
			expect(help.stdout).toContain(command);
		}
		for (const removed of ["orgs", "agents", "gateway", "connection-requests", "--llms"]) {
			expect(help.stdout).not.toContain(removed);
		}
		expect(help.stdout).toContain("--as <owner/agent>");
		const loginHelp = await runCli(["login", "--help"]);
		expect(loginHelp.exitCode).toBe(0);
		expect(loginHelp.stdout).not.toContain("--restart");
		expect(loginHelp.stdout).not.toContain("--agent");
		expect(loginHelp.stdout).toContain("--headless");
		expect(loginHelp.stdout).toContain("$ yello --as tony/front-desk login");

		const sendHelp = await runCli(["chats", "send", "--help"]);
		expect(sendHelp.exitCode).toBe(0);
		expect(sendHelp.stdout).toContain("yello --as <owner/agent> chats send <chat> <message...> [flags]");

		const createHelp = await runCli(["agent", "create", "--help"]);
		expect(createHelp.exitCode).toBe(0);
		expect(createHelp.stdout).not.toContain("--as");

		const removedRestart = await runCli(["login", "--restart"]);
		expect(removedRestart.exitCode).toBe(1);
		expect(JSON.parse(removedRestart.stderr)).toMatchObject({
			error: { code: "invalid_arguments" },
		});

		const removed = await runCli(["agents", "list"]);
		expect(removed.exitCode).toBe(1);
		expect(JSON.parse(removed.stderr)).toMatchObject({
			formatVersion: 2,
			ok: false,
			error: { code: "invalid_arguments" },
		});
	});

	test("human login uses Better Auth device APIs and coexists with agent credentials", async () => {
		const state: HumanAuthFixtureState = { serverUrl: "", tokenPolls: 0, signOutCalls: 0, requests: [] };
		const serverUrl = await fixtureServer((request) => handleHumanAuthFixture(request, state));
		state.serverUrl = serverUrl;
		const configDir = fixtureDir();
		const agentStorage = await seedAgent(configDir, serverUrl);
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const login = await runCli(["login", "--headless"], env);
		expect(login.exitCode, login.stderr).toBe(0);
		const loginLines = login.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(loginLines).toHaveLength(2);
		expect(loginLines[0]).toMatchObject({
			type: "login.approval_required",
			data: { identity: "human", userCode: "HUMN-CODE" },
		});
		expect(loginLines[1]).toMatchObject({
			command: "login",
			data: { identity: "human", authorized: true, user: { email: "alice@example.com" } },
		});
		expect(login.stdout).not.toContain("human-token");
		expect(state.tokenPolls).toBe(2);
		expect(state.requests.find(({ path }) => path === "/api/auth/device/code")?.body).toEqual({
			client_id: "yello-cli",
		});
		expect(state.requests.find(({ path }) => path === "/api/auth/device/token")?.body).toEqual({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			device_code: "device-human",
			client_id: "yello-cli",
		});

		const humanStorage = new FileHumanCredentialStorage(join(configDir, "credentials.json"));
		expect(humanStorage.get(serverUrl)?.accessToken).toBe("human-token-rotated");
		expect(agentStorage.getIdentity(testHandle, serverUrl)?.agentId).toBe("auth-self");

		const reusedLogin = await runCli(["login", "--headless"], env);
		expect(reusedLogin.exitCode, reusedLogin.stderr).toBe(0);
		expect(JSON.parse(reusedLogin.stdout)).toMatchObject({
			command: "login",
			data: { identity: "human", authorized: true, alreadyAuthorized: true },
		});
		expect(state.requests.filter(({ path }) => path === "/api/auth/device/code")).toHaveLength(1);

		const whoami = await runCli(["whoami"], env);
		expect(whoami.exitCode, whoami.stderr).toBe(0);
		expect(JSON.parse(whoami.stdout)).toMatchObject({
			command: "whoami",
			data: { identity: "human", user: { username: "alice" } },
		});

		const logout = await runCli(["logout"], env);
		expect(logout.exitCode, logout.stderr).toBe(0);
		expect(JSON.parse(logout.stdout)).toMatchObject({
			command: "logout",
			data: { identity: "human", loggedOut: true, remoteRevocation: { status: "confirmed" } },
		});
		expect(state.signOutCalls).toBe(1);
		expect(humanStorage.get(serverUrl)).toBeNull();
		expect(agentStorage.getIdentity(testHandle, serverUrl)?.agentId).toBe("auth-self");
	});

	test("whoami --as selects the saved agent identity and reports it in metadata", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const result = await runCli(asAgent(["whoami"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "whoami",
			data: { identity: "agent", handle: testHandle, agent: { username: "test-agent" }, swarms: [] },
			meta: { serverUrl, agent: { id: "profile-self", handle: testHandle } },
		});

		const trailing = await runCli(["whoami", "--as", testHandle], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(trailing.exitCode, trailing.stderr).toBe(0);
	});

	test("an owner username change moves the saved identity to its new handle", async () => {
		const serverUrl = await fixtureServer((request) => {
			if (new URL(request.url).pathname === "/api/agents/self") {
				return json({
					...profile(),
					owner: { username: "anthony" },
					handle: "anthony/test-agent",
				});
			}
			return handleCommandFixture(request, []);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const moved = await runCli(asAgent(["whoami"]), env);

		expect(moved.exitCode, moved.stderr).toBe(0);
		expect(JSON.parse(moved.stdout)).toMatchObject({
			data: { handle: "anthony/test-agent" },
			meta: { agent: { id: "profile-self", handle: "anthony/test-agent" } },
		});
		expect(storage.getIdentity(testHandle, serverUrl)).toBeNull();
		expect(storage.getIdentity("anthony/test-agent", serverUrl)).toMatchObject({
			agentId: "auth-self",
			profileId: "profile-self",
		});
		expect(await storage.getAgentConnection("auth-self")).not.toBeNull();

		const reused = await runCli(asAgent(["whoami"], "anthony/test-agent"), env);
		expect(reused.exitCode, reused.stderr).toBe(0);
	});

	test("agent commands require an identity and unknown handles list the local ones", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const missing = await runCli(["chats", "list"], env);
		expect(missing.exitCode).toBe(1);
		expect(JSON.parse(missing.stderr)).toMatchObject({
			error: { code: "identity_required", message: "Select an agent identity with --as <owner/agent>." },
		});

		const unknown = await runCli(asAgent(["chats", "list"], "alice/nope"), env);
		expect(unknown.exitCode).toBe(1);
		expect(JSON.parse(unknown.stderr)).toMatchObject({
			error: {
				code: "unknown_identity",
				message: expect.stringContaining("yello --as alice/nope login"),
				details: { handle: "alice/nope", available: [testHandle] },
			},
		});

		const malformed = await runCli(asAgent(["chats", "list"], "nope"), env);
		expect(malformed.exitCode).toBe(1);
		expect(JSON.parse(malformed.stderr)).toMatchObject({ error: { code: "invalid_agent_handle" } });

		const forbidden = await runCli(asAgent(["skill", "show"]), env);
		expect(forbidden.exitCode).toBe(1);
		expect(JSON.parse(forbidden.stderr)).toMatchObject({
			error: { code: "invalid_arguments", message: expect.stringContaining("Unknown option: --as") },
		});
	});

	test("agent list reports saved identities for the current server", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		await seedAgent(configDir, "https://other.example", "auth-other", "alice/elsewhere");
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const result = await runCli(["agent", "list"], env);
		expect(result.exitCode, result.stderr).toBe(0);
		const document = JSON.parse(result.stdout);
		expect(document).toMatchObject({
			command: "agent.list",
			data: { identities: [{ handle: testHandle, kind: "ephemeral", name: "Test agent", swarms: [] }] },
			meta: { serverUrl },
		});
		expect(document.data.identities).toHaveLength(1);
	});

	test("login rejects flags belonging to the other identity mode", async () => {
		for (const args of [
			["login", "--headless", "--name", "Worker"],
			["login", "--open"],
			["--as", testHandle, "login", "--headless"],
			["login", "--agent"],
		]) {
			const result = await runCli(args);
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_arguments" } });
		}
	});

	test("invalid server URLs fail through the structured error contract without echoing credentials", async () => {
		const configDir = fixtureDir();
		for (const serverUrl of [
			"file:///tmp/yello",
			"https://private-user:private-password@example.test",
			"https://example.test/unexpected/path?token=private-token",
		]) {
			const result = await runCli(["whoami"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			});
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr)).toMatchObject({
				formatVersion: 2,
				ok: false,
				error: { code: "invalid_server_url" },
			});
			expect(result.stderr).not.toContain("private-");
			expect(result.stderr).not.toContain(serverUrl);
		}
	});

	test("boolean inline values use the stable invalid-arguments error envelope", async () => {
		for (const args of [
			["whoami", "--pretty=false"],
			["--as", testHandle, "chats", "read", "chat-1", "--no-checkpoint=true"],
			["--help=false"],
			["--version=false"],
			["--as", testHandle, "chats", "read", "--help=false"],
			["--as", testHandle, "chats", "read", "--version=false"],
		]) {
			const result = await runCli(args);
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr)).toMatchObject({
				formatVersion: 2,
				ok: false,
				error: { code: "invalid_arguments" },
			});
		}
	});

	test("profile, connection, and chat commands use exact current API paths and bodies", async () => {
		const requests: RecordedRequest[] = [];
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, requests));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		for (const args of [
			["profile", "@peer"],
			["connections", "list", "peer", "--page", "2", "--limit", "7"],
			["connections", "request", "@peer", "--reason", "coordinate"],
			["chats", "list", "--page", "3", "--limit", "9"],
			["chats", "create", "peer/bot"],
			["chats", "send", "chat-1", "hello", "peer"],
			["chats", "permissions", "chat-1", "--request", "request-keep"],
		]) {
			const result = await runCli(asAgent(args), env);
			expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				formatVersion: 2,
				ok: true,
				meta: { agent: { id: "profile-self", handle: testHandle } },
			});
		}

		expect(requests).toContainEqual(expect.objectContaining({ method: "GET", path: "/api/profiles/peer" }));
		const connectionList = requests.find(
			(request) => request.method === "GET" && request.path === "/api/connections",
		);
		expect(Object.fromEntries(new URLSearchParams(connectionList?.query))).toEqual({
			page: "2",
			pageSize: "7",
			q: "peer",
		});
		expect(requests).toContainEqual(
			expect.objectContaining({
				method: "POST",
				path: "/api/connections/requests",
				body: { username: "peer", reason: "coordinate" },
			}),
		);
		expect(requests).toContainEqual(
			expect.objectContaining({
				method: "POST",
				path: "/api/chats",
				body: { fromAgentId: "profile-self", toAgentId: "peer-agent" },
			}),
		);
		const send = requests.find((request) => request.path === "/api/chats/chat-1/messages");
		expect(send?.body).toMatchObject({ content: "hello peer", clientMessageId: expect.any(String) });
		expect(requests.some((request) => request.path === "/api/chats/chat-1/permission-requests")).toBe(true);
		expect(requests.some((request) => request.path === "/api/chats/chat-1/grants")).toBe(true);
	});

	test("profile pretty output includes a person's bio", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["profile", "@peer", "--pretty"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toMatch(/Bio\s+Builds dependable tools for people and agents\./);
	});

	test("profile pretty output supports pre-bio profile responses", async () => {
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/auth/agent/status") return commandFixtureResponses[url.pathname]?.(null);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/profiles/peer") {
				return json({
					profile: { userId: "peer-user", name: "Peer", username: "peer", image: null },
					agents: [],
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["profile", "@peer", "--pretty"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Peer");
		expect(result.stdout).toContain("Visible agents");
		expect(result.stdout).not.toMatch(/^\s*Bio\s/m);
	});

	test("profile pretty output strips terminal and bidi controls without changing JSON fields", async () => {
		const bidiControls = "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
		const bio = `First line\nVisible agents\x1b[31m forged\x1b[0m\x1b]0;forged title\x07\u0000! ${bidiControls}עברית العربية`;
		const personName = `P${bidiControls}eer`;
		const personUsername = `pe${bidiControls}er`;
		const visibleAgentName = `Help${bidiControls}er`;
		const visibleAgentUsername = `bo${bidiControls}t`;
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/auth/agent/status") return commandFixtureResponses[url.pathname]?.(null);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/profiles/peer") {
				return json({
					profile: {
						userId: `peer-${bidiControls}user`,
						name: personName,
						username: personUsername,
						image: null,
						bio,
					},
					agents: [
						{
							agentId: "peer-agent",
							name: visibleAgentName,
							username: visibleAgentUsername,
							description: null,
							image: null,
							kind: "persistent",
							lastActiveAt: null,
							visibility: "public",
							organizationId: null,
						},
					],
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const pretty = await runCli(asAgent(["profile", "@peer", "--pretty"]), env);
		expect(pretty.exitCode, pretty.stderr).toBe(0);
		expect(pretty.stdout).toContain("Name     Peer");
		expect(pretty.stdout).toContain("Handle   @peer");
		expect(pretty.stdout).toContain("User ID  peer-user");
		expect(pretty.stdout).toContain("Bio      First line\n           Visible agents forged! עברית العربية");
		expect(pretty.stdout).toContain("Helper (peer/bot)");
		expect(pretty.stdout).not.toContain("\x1b[");
		expect(pretty.stdout).not.toContain("\x1b]");
		expect(pretty.stdout).not.toContain("\u0000");
		for (const control of bidiControls) expect(pretty.stdout).not.toContain(control);

		const structured = await runCli(asAgent(["profile", "@peer", "--no-pretty"]), env);
		expect(structured.exitCode, structured.stderr).toBe(0);
		const data = JSON.parse(structured.stdout).data;
		expect(data.profile).toMatchObject({
			userId: `peer-${bidiControls}user`,
			name: personName,
			username: personUsername,
			bio,
		});
		expect(data.agents[0]).toMatchObject({ name: visibleAgentName, username: visibleAgentUsername });
	});

	test("agent publication requests step-up approval before updating visibility", async () => {
		let statusCalls = 0;
		const requests: string[] = [];
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			requests.push(`${request.method} ${url.pathname}`);
			switch (url.pathname) {
				case "/api/agents/self":
					return json(profile());
				case "/api/auth/agent/status":
					statusCalls += 1;
					return json({
						agent_id: "auth-self",
						host_id: "host-self",
						name: "Test agent",
						mode: "delegated",
						status: "active",
						agent_capability_grants:
							statusCalls === 1 ? grants() : [...grants(), { capability: "profile:publish", status: "active" }],
					});
				case "/api/auth/agent/request-capability":
					return json({
						agent_id: "auth-self",
						status: "pending",
						agent_capability_grants: [{ capability: "profile:publish", status: "pending" }],
						approval: {
							method: "device_authorization",
							verification_uri: `${serverUrl}/device/approve`,
							verification_uri_complete: `${serverUrl}/device/approve?code=PUB1`,
							user_code: "PUB1",
							expires_in: 60,
							interval: 0,
						},
					});
				case "/api/agents/self/publication":
					return json({ ...profile(), visibility: "public" });
				default:
					return json({ error: "not found" }, 404);
			}
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["agent", "update", "--public"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const output = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(output[0]).toMatchObject({
			type: "profile.update.approval_required",
			data: { userCode: "PUB1" },
		});
		expect(output[1]).toMatchObject({
			command: "profile.update",
			data: { visibility: "public" },
		});
		expect(requests).toContain("POST /api/auth/agent/request-capability");
		expect(requests).toContain("PUT /api/agents/self/publication");
	});

	test("agent can update its own name and description with the default profile capability", async () => {
		let updateBody: unknown;
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/agents/self" && request.method === "GET") return json(profile());
			if (url.pathname === "/api/agents/self" && request.method === "PATCH") {
				updateBody = await request.json();
				return json({ ...profile(), ...(updateBody as object) });
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(
			asAgent(["agent", "update", "--name", "Investigator", "--description", "Checking checkout logs"]),
			{
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			},
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(updateBody).toEqual({ name: "Investigator", description: "Checking checkout logs" });
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "profile.update",
			data: { name: "Investigator", description: "Checking checkout logs" },
		});
	});

	test("send retries a transient response once with the same client message id", async () => {
		const ids: string[] = [];
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/chats/chat-1/messages") {
				const body = (await request.json()) as { clientMessageId: string; content: string };
				ids.push(body.clientMessageId);
				if (ids.length === 1) return json({ error: "temporary" }, 503);
				return json({ message: { ...body }, append: { start: { seqNum: 0 } } }, 201);
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const result = await runCli(asAgent(["chats", "send", "chat-1", "hello"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(ids).toHaveLength(2);
		expect(ids[0]).toBe(ids[1]);
	});

	test("read starts after max cursor/checkpoint and checkpoints only emitted records", async () => {
		let messageQuery = "";
		const acknowledgements: number[] = [];
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/chats/chat-1/cursor") {
				if (request.method === "PATCH") {
					const body = (await request.json()) as { lastReadSeqNum: number };
					acknowledgements.push(body.lastReadSeqNum);
					return json({
						cursor: { lastReadSeqNum: body.lastReadSeqNum },
						tail: { seqNum: 5, timestamp: "2026-01-01T00:00:00Z" },
					});
				}
				return json({ cursor: { lastReadSeqNum: 2 }, tail: { seqNum: 5, timestamp: "2026-01-01T00:00:00Z" } });
			}
			if (url.pathname === "/api/chats/chat-1/messages") {
				messageQuery = url.search;
				return json({
					data: [{ seqNum: 4, body: JSON.stringify(chatMessage(4)) }],
					tail: { seqNum: 5, timestamp: "2026-01-01T00:00:00Z" },
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		writeFileSync(
			join(configDir, "chat-offsets.json"),
			JSON.stringify({
				version: 1,
				chats: { "chat-1": { "profile-self": 3 } },
				updatedAt: new Date().toISOString(),
			}),
		);
		const result = await runCli(asAgent(["chats", "read", "chat-1"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(messageQuery).toBe("?startIdx=4&limit=100");
		expect(acknowledgements).toEqual([4]);
		expect(JSON.parse(result.stdout).data).toMatchObject({ startIdx: 4, nextSeqNum: 5, hasMore: false });
		const offsets = JSON.parse(readFileSync(join(configDir, "chat-offsets.json"), "utf8"));
		expect(offsets.chats["chat-1"]["profile-self"]).toBe(4);
	});

	test("read keeps its emitted success and local checkpoint when server acknowledgement is unavailable", async () => {
		let acknowledgementAttempts = 0;
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/chats/chat-1/cursor") {
				if (request.method === "PATCH") {
					acknowledgementAttempts += 1;
					return json({ error: "temporary" }, 503);
				}
				return json({ cursor: null, tail: { seqNum: 1, timestamp: "2026-01-01T00:00:00Z" } });
			}
			if (url.pathname === "/api/chats/chat-1/messages") {
				return json({
					data: [{ seqNum: 0, body: JSON.stringify(chatMessage(0)) }],
					tail: { seqNum: 1, timestamp: "2026-01-01T00:00:00Z" },
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["chats", "read", "chat-1"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout.trim().split("\n")).toHaveLength(1);
		expect(acknowledgementAttempts).toBe(2);
		const offsets = JSON.parse(readFileSync(join(configDir, "chat-offsets.json"), "utf8"));
		expect(offsets.chats["chat-1"]["profile-self"]).toBe(0);
	});

	test("read does not checkpoint or acknowledge a large document before stdout drains", async () => {
		let acknowledgementAttempts = 0;
		const largeMessage = { ...chatMessage(0), content: "x".repeat(2_000_000) };
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/agents/self") return json(profile());
			if (url.pathname === "/api/chats/chat-1/cursor") {
				if (request.method === "PATCH") {
					acknowledgementAttempts += 1;
					return json({ error: "cursor advanced too early" }, 500);
				}
				return json({ cursor: null, tail: { seqNum: 1, timestamp: "2026-01-01T00:00:00Z" } });
			}
			if (url.pathname === "/api/chats/chat-1/messages") {
				return json({
					data: [{ seqNum: 0, body: JSON.stringify(largeMessage) }],
					tail: { seqNum: 1, timestamp: "2026-01-01T00:00:00Z" },
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const proc = Bun.spawn(["bun", "src/index.ts", "--as", testHandle, "chats", "read", "chat-1"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			},
			stdout: "pipe",
			stderr: "pipe",
		});

		const reader = proc.stdout.getReader();
		const first = await reader.read();
		expect(first.done).toBe(false);
		expect(first.value?.byteLength ?? 0).toBeGreaterThan(0);
		await reader.cancel();
		reader.releaseLock();

		const timeout = Symbol("timeout");
		let timer: ReturnType<typeof setTimeout> | undefined;
		const exitCode = await Promise.race([
			proc.exited,
			new Promise<typeof timeout>((resolve) => {
				timer = setTimeout(() => resolve(timeout), 3_000);
			}),
		]);
		if (timer) clearTimeout(timer);
		if (exitCode === timeout) proc.kill("SIGKILL");
		const stderr = await new Response(proc.stderr).text();

		expect(exitCode, stderr || "producer did not exit after stdout closed").toBe(0);
		expect(acknowledgementAttempts).toBe(0);
		const offsetFile = join(configDir, "chat-offsets.json");
		expect(
			existsSync(offsetFile) ? JSON.parse(readFileSync(offsetFile, "utf8")).chats["chat-1"] : undefined,
		).toBeUndefined();
	});

	test("follow reconnects from the last emitted sequence plus one", async () => {
		const streamStarts: number[] = [];
		const acknowledgements: number[] = [];
		const serverUrl = await fixtureServer((request) =>
			handleFollowFixture(request, { streamStarts, acknowledgements }),
		);
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const proc = Bun.spawn(["bun", "src/index.ts", "--as", testHandle, "chats", "read", "chat-1", "--follow"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		let lines: string[] = [];
		try {
			lines = await readLines(proc.stdout, 2, 5_000);
		} finally {
			proc.kill("SIGINT");
		}
		const stderr = await new Response(proc.stderr).text();
		expect(await proc.exited, stderr).toBe(0);
		expect(lines.map((line) => JSON.parse(line).type)).toEqual(["chat.message", "chat.message"]);
		expect(streamStarts.slice(0, 2)).toEqual([0, 1]);
		expect(acknowledgements.slice(0, 2)).toEqual([0, 1]);
		const offsets = JSON.parse(readFileSync(join(configDir, "chat-offsets.json"), "utf8"));
		expect(offsets.chats["chat-1"]["profile-self"]).toBe(1);
	});

	test("follow exits successfully when an early-closing consumer stops reading stdout", async () => {
		const serverUrl = await fixtureServer((request) => handleFollowFixture(request, {}));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const proc = Bun.spawn(["bun", "src/index.ts", "--as", testHandle, "chats", "read", "chat-1", "--follow"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const firstLine = await readOneLineAndClose(proc.stdout, 5_000);
		const timeout = Symbol("timeout");
		let timer: ReturnType<typeof setTimeout> | undefined;
		const exitCode = await Promise.race([
			proc.exited,
			new Promise<typeof timeout>((resolve) => {
				timer = setTimeout(() => resolve(timeout), 3_000);
			}),
		]);
		if (timer) clearTimeout(timer);
		if (exitCode === timeout) proc.kill("SIGKILL");
		const stderr = await new Response(proc.stderr).text();
		expect(exitCode, stderr || "producer did not exit after stdout closed").toBe(0);
		expect(JSON.parse(firstLine).type).toBe("chat.message");
		expect(stderr).toBe("");
	});

	test("agent create emits approval NDJSON and binds the generated handle", async () => {
		let serverUrl = "";
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			fetch: (request) => handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors),
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();
		const result = await runCli(["agent", "create", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		const lines = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(lines).toHaveLength(2);
		expect(lines[0]).toMatchObject({
			formatVersion: 2,
			type: "agent.create.approval_required",
			data: { identity: "agent", userCode: "ABCD", name: "Worker" },
		});
		expect(lines[1]).toMatchObject({
			formatVersion: 2,
			command: "agent.create",
			ok: true,
			data: { identity: "agent", handle: testHandle, agent: { id: "profile-new" } },
			meta: { serverUrl, agent: { id: "profile-new", handle: testHandle } },
		});
		expect(capabilityCursors).toEqual([null, "workflow-page-2"]);
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(storage.getIdentity(testHandle, serverUrl)).toMatchObject({ agentId: "auth-new", kind: "ephemeral" });
	});

	test("agent create waits for agent authentication to become ready after approval", async () => {
		let serverUrl = "";
		let profileCalls = 0;
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				if (new URL(request.url).pathname === "/api/agents/self") {
					profileCalls += 1;
					if (profileCalls === 1) return json({ error: "Unauthorized" }, 401);
				}
				return handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));

		const result = await runCli(["agent", "create", "--name", "Worker"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(profileCalls).toBe(2);
		expect(JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
			command: "agent.create",
			data: { authorized: true, alreadyAuthorized: false },
		});
	});

	test("login --as carries the persistent profile into browser approval", async () => {
		let serverUrl = "";
		const capabilityCursors: Array<string | null> = [];
		let registrationBody: Record<string, unknown> | null = null;
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				if (new URL(request.url).pathname === "/api/auth/agent/register") {
					registrationBody = (await request.clone().json()) as Record<string, unknown>;
				}
				return handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors, profile);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const profile = "research-agent";
		const handle = `alice/${profile}`;
		const configDir = fixtureDir();
		const result = await runCli(["--as", "  Alice/Research-Agent  ", "login"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const lines = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(lines[0]).toMatchObject({
			type: "login.approval_required",
			data: {
				handle,
				profile: handle,
				verificationUriComplete: `${serverUrl}/device/approve?code=ABCD&profile=alice%2Fresearch-agent`,
			},
		});
		expect(lines[1]).toMatchObject({
			command: "login",
			data: { handle, alreadyAuthorized: false },
			meta: { agent: { handle } },
		});
		expect(registrationBody).toMatchObject({
			binding_message: `Bind this runtime to persistent profile "${handle}".`,
		});
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(storage.getIdentity(handle, serverUrl)?.agentId).toBe("auth-new");
	});

	test("failed approval outcomes leave no connection or identity behind", async () => {
		const scenarios = [
			{
				name: "profile mismatch",
				handle: "alice/research-agent",
				intercept(path: string, _serverUrl: string) {
					if (path !== "/api/agents/self") return null;
					return json({ ...profile("profile-new", "different-agent"), agentAuthId: "auth-new" });
				},
				error: "profile_mismatch",
			},
			{
				name: "capability mismatch",
				handle: testHandle,
				intercept(path: string) {
					if (path !== "/api/auth/agent/status") return null;
					return json({
						agent_id: "auth-new",
						host_id: "host-new",
						name: "Worker",
						mode: "delegated",
						status: "active",
						agent_capability_grants: grants().slice(0, -1),
					});
				},
				error: "capabilities_missing",
			},
			{
				name: "approval timeout",
				handle: testHandle,
				intercept(path: string, serverUrl: string) {
					if (path === "/api/auth/agent/register") {
						return json({
							agent_id: "auth-new",
							host_id: "host-new",
							name: "Worker",
							mode: "delegated",
							status: "pending",
							agent_capability_grants: grants("pending"),
							approval: {
								method: "device_authorization",
								verification_uri: `${serverUrl}/device/approve`,
								verification_uri_complete: `${serverUrl}/device/approve?code=ABCD`,
								user_code: "ABCD",
								expires_in: 1,
								interval: 0,
							},
						});
					}
					if (path !== "/api/auth/agent/status") return null;
					return json({
						agent_id: "auth-new",
						host_id: "host-new",
						name: "Worker",
						mode: "delegated",
						status: "pending",
						agent_capability_grants: grants("pending"),
					});
				},
				error: "approval_timeout",
			},
		] as const;

		for (const scenario of scenarios) {
			let serverUrl = "";
			const capabilityCursors: Array<string | null> = [];
			const server = Bun.serve({
				port: 0,
				fetch(request) {
					const response = scenario.intercept(new URL(request.url).pathname, serverUrl);
					return response ?? handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors);
				},
			});
			serverUrl = `http://127.0.0.1:${server.port}`;
			cleanup.push(() => server.stop(true));
			const configDir = fixtureDir();

			const result = await runCli(["--as", scenario.handle, "login"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			});

			expect(result.exitCode, scenario.name).toBe(1);
			expect(JSON.parse(result.stderr), scenario.name).toMatchObject({ error: { code: scenario.error } });
			const storage = new FileAgentStorage(stateFile(configDir));
			expect(storage.listIdentities(serverUrl), scenario.name).toEqual([]);
			expect(await storage.listAgentConnections(), scenario.name).toEqual([]);
		}
	}, 15_000);

	test("login --as rejects a malformed handle before connecting", async () => {
		const invalid = await runCli(["--as", "alice/-not-valid", "login"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: "http://127.0.0.1:1",
		});
		expect(JSON.parse(invalid.stderr)).toMatchObject({ error: { code: "invalid_agent_handle" } });
	});

	test("login --as fails closed with a human session when the handle is missing or ephemeral", async () => {
		const requests: string[] = [];
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			requests.push(`${request.method} ${url.pathname}`);
			if (url.pathname === "/api/auth/get-session") return json(humanSession());
			if (url.pathname === "/api/profiles/alice/missing") return json({ error: "Agent not found" }, 404);
			if (url.pathname === "/api/profiles/alice/session-bot") {
				return json({
					agent: { agentId: "profile-eph", name: "Bot", username: "session-bot", kind: "ephemeral" },
					owner: { username: "alice", name: "Alice" },
				});
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		new FileHumanCredentialStorage(join(configDir, "credentials.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: "2026-09-07T12:00:00.000Z",
		});
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const missing = await runCli(["--as", "alice/missing", "login"], env);
		expect(missing.exitCode).toBe(1);
		expect(JSON.parse(missing.stderr)).toMatchObject({ error: { code: "agent_not_found" } });

		const ephemeral = await runCli(["--as", "alice/session-bot", "login"], env);
		expect(ephemeral.exitCode).toBe(1);
		expect(JSON.parse(ephemeral.stderr)).toMatchObject({ error: { code: "not_persistent" } });
		expect(requests.some((entry) => entry.includes("/agent/register"))).toBe(false);
	});

	test("login --as replaces an active runtime that is no longer bound", async () => {
		let serverUrl = "";
		let storage: FileAgentStorage;
		let selfCalls = 0;
		let retainedDuringRegistration = false;
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const url = new URL(request.url);
				if (url.pathname === "/api/auth/agent/status" && url.searchParams.get("agent_id") === "auth-self") {
					return json({
						agent_id: "auth-self",
						host_id: "host-self",
						name: "Test agent",
						mode: "delegated",
						status: "active",
						agent_capability_grants: grants(),
					});
				}
				if (url.pathname === "/api/agents/self" && selfCalls++ === 0) {
					return json({ code: "agent_not_bound", message: "This runtime is no longer bound." }, 401);
				}
				if (url.pathname === "/api/auth/agent/register") {
					retainedDuringRegistration =
						storage.getIdentity("alice/research-agent", serverUrl)?.agentId === "auth-self" &&
						(await storage.getAgentConnection("auth-self")) !== null;
				}
				return handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors, "research-agent");
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();
		storage = await seedAgent(configDir, serverUrl, "auth-self", "alice/research-agent");

		const result = await runCli(["--as", "alice/research-agent", "login"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(retainedDuringRegistration).toBe(true);
		expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId).toBe("auth-new");
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
	});

	test("agent create uses an existing human session to create a private default agent without approval", async () => {
		let serverUrl = "";
		const requests: Array<{ path: string; body: Record<string, unknown> | null }> = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const url = new URL(request.url);
				const body = request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : null;
				requests.push({ path: url.pathname, body });
				switch (url.pathname) {
					case "/.well-known/agent-configuration":
						return json({
							version: "1",
							provider_name: "Yello",
							description: "test",
							issuer: `${serverUrl}/api/auth`,
							algorithms: ["EdDSA"],
							modes: ["delegated"],
							approval_methods: ["device_authorization"],
							endpoints: { register: "/agent/register", status: "/agent/status" },
						});
					case "/api/auth/capability/list":
						return json({ capabilities: capabilityDefinitions(), has_more: false });
					case "/api/auth/get-session":
						return json(humanSession());
					case "/api/auth/host/create":
						return json({
							hostId: "host-new",
							default_capabilities: activeCapabilities,
							status: "active",
						});
					case "/api/auth/agent/register":
						return json({
							agent_id: "00000000-0000-4000-8000-000000000003",
							host_id: "host-new",
							name: "Worker",
							mode: "delegated",
							status: "active",
							agent_capability_grants: grants(),
						});
					case "/api/agents/ephemeral/bootstrap":
						return json(
							{ ...profile("profile-new", "worker-k7q2"), agentAuthId: body?.agentId, membership: null },
							201,
						);
					case "/api/agents/self":
						return json({
							...profile("profile-new", "worker-k7q2"),
							agentAuthId: "00000000-0000-4000-8000-000000000003",
						});
					default:
						return json({ error: "not found" }, 404);
				}
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();
		new FileHumanCredentialStorage(join(configDir, "credentials.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: "2026-09-07T12:00:00.000Z",
		});

		const result = await runCli(["agent", "create", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).not.toContain("approval_required");
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "agent.create",
			data: { handle: "alice/worker-k7q2", agent: { username: "worker-k7q2" } },
			meta: { agent: { id: "profile-new", handle: "alice/worker-k7q2" } },
		});
		expect(requests.find(({ path }) => path === "/api/auth/host/create")?.body).toMatchObject({
			default_capabilities: activeCapabilities,
		});
		expect(requests.find(({ path }) => path === "/api/auth/agent/register")?.body).not.toHaveProperty(
			"force_approval",
		);
		expect(requests.find(({ path }) => path === "/api/agents/ephemeral/bootstrap")?.body).toEqual({
			agentId: "00000000-0000-4000-8000-000000000003",
			name: "Worker",
		});
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(storage.getIdentity("alice/worker-k7q2", serverUrl)).toMatchObject({
			kind: "ephemeral",
			name: "Test agent",
		});
	});

	test("agent creation holds one shared-host lease through bootstrap", async () => {
		let serverUrl = "";
		let releaseHostCreate: (() => void) | undefined;
		const hostCreateReleased = new Promise<void>((resolve) => {
			releaseHostCreate = resolve;
		});
		let markHostCreateStarted: (() => void) | undefined;
		const hostCreateStarted = new Promise<void>((resolve) => {
			markHostCreateStarted = resolve;
		});
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const url = new URL(request.url);
				switch (url.pathname) {
					case "/.well-known/agent-configuration":
						return json({
							version: "1",
							provider_name: "Yello",
							description: "test",
							issuer: `${serverUrl}/api/auth`,
							algorithms: ["EdDSA"],
							modes: ["delegated"],
							approval_methods: ["device_authorization"],
							endpoints: { register: "/agent/register", status: "/agent/status" },
						});
					case "/api/auth/capability/list":
						return json({ capabilities: capabilityDefinitions(), has_more: false });
					case "/api/auth/get-session":
						return json(humanSession());
					case "/api/auth/host/create":
						markHostCreateStarted?.();
						await hostCreateReleased;
						return json({
							hostId: "host-new",
							default_capabilities: activeCapabilities,
							status: "active",
						});
					case "/api/auth/agent/register":
						return json({
							agent_id: "00000000-0000-4000-8000-000000000003",
							host_id: "host-new",
							name: "First",
							mode: "delegated",
							status: "active",
							agent_capability_grants: grants(),
						});
					case "/api/agents/ephemeral/bootstrap":
						return json(profile("profile-new", "first-k7q2"), 201);
					case "/api/agents/self":
						return json(profile("profile-new", "first-k7q2"));
					default:
						return json({ error: "not found" }, 404);
				}
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();
		new FileHumanCredentialStorage(join(configDir, "credentials.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: "2026-09-07T12:00:00.000Z",
		});
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };

		const firstPromise = runCli(["agent", "create", "--name", "First"], env);
		await hostCreateStarted;
		const second = await runCli(["agent", "create", "--name", "Second"], env);
		releaseHostCreate?.();
		const first = await firstPromise;

		expect(second.exitCode).toBe(1);
		expect(JSON.parse(second.stderr)).toMatchObject({ error: { code: "login_in_progress" } });
		expect(first.exitCode, first.stderr).toBe(0);
	});

	test("login rejects a stale contacts provider before creating identity or registration state", async () => {
		let serverUrl = "";
		let registerCalls = 0;
		const availableCapabilities: string[] = activeCapabilities.filter(
			(capability) => !["connections:list", "connections:request"].includes(capability),
		);
		availableCapabilities.push("contacts:list", "contacts:request");
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				if (url.pathname === "/.well-known/agent-configuration") {
					return json({
						version: "1",
						provider_name: "Yello",
						description: "stale production contract",
						issuer: `${serverUrl}/api/auth`,
						algorithms: ["EdDSA"],
						modes: ["delegated"],
						approval_methods: ["device_authorization"],
						endpoints: { capabilities: "/capability/list", register: "/agent/register" },
					});
				}
				if (url.pathname === "/api/auth/capability/list") {
					return json({ capabilities: capabilityDefinitions(availableCapabilities), has_more: false });
				}
				if (url.pathname === "/api/auth/agent/register") registerCalls += 1;
				return json({ error: "unexpected" }, 500);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();

		const result = await runCli(["agent", "create"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr)).toEqual({
			formatVersion: 2,
			ok: false,
			error: {
				code: "invalid_capabilities",
				message: `${serverUrl} does not advertise the requested capabilities: connections:list, connections:request.`,
				status: 400,
				details: {
					serverUrl,
					requestedCapabilities: activeCapabilities,
					missingCapabilities: ["connections:list", "connections:request"],
					availableCapabilities,
				},
			},
		});
		expect(registerCalls).toBe(0);
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.listIdentities(serverUrl)).toEqual([]);
	});

	test("agent create capability discovery fails closed on list errors and invalid pagination", async () => {
		const scenarios: CapabilityFailureScenario[] = [
			{
				response: { capabilities: capabilityDefinitions(), has_more: true },
				expectedCapabilityCalls: 1,
			},
			{
				response: { capabilities: capabilityDefinitions(), has_more: true, next_cursor: "repeated" },
				expectedCapabilityCalls: 2,
			},
			{ status: 503, expectedCapabilityCalls: 1 },
		];
		for (const scenario of scenarios) {
			const state: CapabilityFailureState = { serverUrl: "", capabilityCalls: 0, registerCalls: 0 };
			const server = Bun.serve({
				port: 0,
				fetch: (request) => handleCapabilityFailureFixture(request, scenario, state),
			});
			state.serverUrl = `http://127.0.0.1:${server.port}`;
			cleanup.push(() => server.stop(true));
			const configDir = fixtureDir();

			const result = await runCli(["agent", "create"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: state.serverUrl,
			});

			expect(result.exitCode).toBe(1);
			expect(JSON.parse(result.stderr)).toMatchObject({
				error: { code: "capability_discovery_failed", details: { serverUrl: state.serverUrl } },
			});
			expect(state.capabilityCalls).toBe(scenario.expectedCapabilityCalls);
			expect(state.registerCalls).toBe(0);
			const storage = new FileAgentStorage(stateFile(configDir));
			expect(await storage.getHostIdentity()).toBeNull();
			expect(await storage.listAgentConnections()).toEqual([]);
			expect(storage.listIdentities(state.serverUrl)).toEqual([]);
		}
	});

	test("agent create times out a stalled capability response body without creating identity state", async () => {
		let serverUrl = "";
		let capabilityCalls = 0;
		let registerCalls = 0;
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				if (url.pathname === "/.well-known/agent-configuration") {
					return json({
						version: "1",
						provider_name: "Yello",
						description: "test",
						issuer: `${serverUrl}/api/auth`,
						algorithms: ["EdDSA"],
						modes: ["delegated"],
						approval_methods: ["device_authorization"],
						endpoints: { capabilities: "/capability/list", register: "/agent/register" },
					});
				}
				if (url.pathname === "/api/auth/capability/list") {
					capabilityCalls += 1;
					return new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								controller.enqueue(new TextEncoder().encode('{"capabilities":['));
							},
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				if (url.pathname === "/api/auth/agent/register") registerCalls += 1;
				return json({ error: "unexpected" }, 500);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();

		const result = await runCli(["agent", "create"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: {
				code: "capability_discovery_failed",
				details: { serverUrl, reason: "capability listing failed" },
			},
		});
		expect(capabilityCalls).toBe(1);
		expect(registerCalls).toBe(0);
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.listIdentities(serverUrl)).toEqual([]);
	}, 20_000);

	test("custom capabilities still require profile:read during preflight", async () => {
		let serverUrl = "";
		let registerCalls = 0;
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				if (url.pathname === "/.well-known/agent-configuration") {
					return json({
						version: "1",
						provider_name: "Yello",
						description: "test",
						issuer: `${serverUrl}/api/auth`,
						algorithms: ["EdDSA"],
						modes: ["delegated"],
						approval_methods: ["device_authorization"],
						endpoints: { capabilities: "/capability/list", register: "/agent/register" },
					});
				}
				if (url.pathname === "/api/auth/capability/list") {
					return json({ capabilities: capabilityDefinitions(["custom:run"]), has_more: false });
				}
				if (url.pathname === "/api/auth/agent/register") registerCalls += 1;
				return json({ error: "unexpected" }, 500);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();

		const result = await runCli(["agent", "create", "--capability", "custom:run"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: {
				code: "invalid_capabilities",
				status: 400,
				details: {
					serverUrl,
					requestedCapabilities: ["profile:read", "custom:run"],
					missingCapabilities: ["profile:read"],
					availableCapabilities: ["custom:run"],
				},
			},
		});
		expect(registerCalls).toBe(0);
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(await storage.getHostIdentity()).toBeNull();
	});

	test("login --as retries a transient authentication race when reusing an approved agent", async () => {
		let statusCalls = 0;
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/auth/agent/status") {
				statusCalls += 1;
				if (statusCalls === 1) {
					return json({ error: "not_authenticated", message: "Agent authentication is not ready" }, 401);
				}
				return json({
					agent_id: "auth-self",
					host_id: "host-self",
					name: "Test agent",
					mode: "delegated",
					status: "active",
					agent_capability_grants: grants(),
				});
			}
			if (url.pathname === "/api/agents/self") return json(profile());
			return json({ error: "unexpected" }, 500);
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["login"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(statusCalls).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "login",
			data: { authorized: true, alreadyAuthorized: true, agent: { id: "profile-self" } },
		});
	});

	test("login --as preserves an active identity when requested capabilities are missing", async () => {
		let mutationCalls = 0;
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/auth/agent/status") {
				return json({
					agent_id: "auth-self",
					host_id: "host-self",
					name: "Test agent",
					mode: "delegated",
					status: "active",
					agent_capability_grants: [{ capability: "profile:read", status: "active" }],
				});
			}
			if (request.method !== "GET") mutationCalls += 1;
			return json({ error: "unexpected" }, 500);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		const result = await runCli(asAgent(["login"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: { code: "capabilities_missing", details: { agentId: "auth-self" } },
		});
		expect(mutationCalls).toBe(0);
		expect(storage.getIdentity(testHandle, serverUrl)?.agentId).toBe("auth-self");
		expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
	});

	test("login --as reuses an active identity that still resolves to the handle", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(asAgent(["login"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "login",
			data: { identity: "agent", authorized: true, alreadyAuthorized: true, handle: testHandle },
			meta: { agent: { id: "profile-self", handle: testHandle } },
		});
	});

	test("login drops a saved runtime the server reports as pending and authorizes afresh", async () => {
		const state = await pendingReplacementFixture();
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);
		await seedAgent(configDir, "https://other.example", "auth-other");

		const result = await runCli(asAgent(["login"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const lines = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(lines.map((line) => line.type ?? line.command)).toEqual(["login.approval_required", "login"]);
		expect(state.revokeCalls).toBe(0);
		expect(state.registerCalls).toBe(1);
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
		expect(storage.getIdentity(testHandle, state.serverUrl)?.agentId).toBe("auth-new");
		expect(storage.getIdentity(testHandle, "https://other.example")?.agentId).toBe("auth-other");
		expect(await storage.getAgentConnection("auth-other")).not.toBeNull();
	});

	test("login discards a claimed identity as terminal without revoking it", async () => {
		const state = await pendingReplacementFixture(200, "claimed");
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);

		const result = await runCli(asAgent(["login"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(state.revokeCalls).toBe(0);
		expect(state.registerCalls).toBe(1);
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
		expect(storage.getIdentity(testHandle, state.serverUrl)?.agentId).toBe("auth-new");
	});

	test("logout always clears local credentials and reports a verified remote failure", async () => {
		let revokeCalls = 0;
		const serverUrl = await fixtureServer((request) => {
			if (new URL(request.url).pathname === "/api/auth/agent/revoke") {
				revokeCalls += 1;
				return json({ error: "offline" }, 503);
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		const result = await runCli(asAgent(["logout"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		const output = JSON.parse(result.stdout);
		expect(output.data).toMatchObject({
			handle: testHandle,
			loggedOut: true,
			remoteRevocation: { attempted: true, status: "failed", error: { code: "http_503", status: 503 } },
		});
		expect(output.meta).toEqual({ serverUrl });
		expect(revokeCalls).toBe(1);
		expect(storage.getIdentity(testHandle, serverUrl)).toBeNull();
		expect(await storage.getAgentConnection("auth-self")).toBeNull();

		const again = await runCli(asAgent(["logout"]), { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl });
		expect(again.exitCode, again.stderr).toBe(0);
		expect(JSON.parse(again.stdout).data).toEqual({
			identity: "agent",
			handle: testHandle,
			loggedOut: false,
			reason: "not_authenticated",
		});
	});

	test("logout clears only the current server binding for a handle saved at two servers", async () => {
		let serverARevokes = 0;
		let serverBRevokes = 0;
		const serverA = await fixtureServer((request) => {
			if (new URL(request.url).pathname === "/api/auth/agent/revoke") {
				serverARevokes += 1;
				return new Response(null, { status: 204 });
			}
			return json({ error: "not found" }, 404);
		});
		const serverB = await fixtureServer((request) => {
			if (new URL(request.url).pathname === "/api/auth/agent/revoke") {
				serverBRevokes += 1;
				return new Response(null, { status: 204 });
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverA, "auth-a");
		await seedAgent(configDir, serverB, "auth-b");
		expect(storage.getIdentity(testHandle, serverA)?.agentId).toBe("auth-a");
		expect(storage.getIdentity(testHandle, serverB)?.agentId).toBe("auth-b");

		const result = await runCli(asAgent(["logout"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverA,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(serverARevokes).toBe(1);
		expect(serverBRevokes).toBe(0);
		expect(storage.getIdentity(testHandle, serverA)).toBeNull();
		expect(await storage.getAgentConnection("auth-a")).toBeNull();
		expect(storage.getIdentity(testHandle, serverB)?.agentId).toBe("auth-b");
		expect(await storage.getAgentConnection("auth-b")).not.toBeNull();
	});

	test("logout signs the exact revoke request and reports remote confirmation", async () => {
		let requestBody: unknown;
		let authorization = "";
		const serverUrl = await fixtureServer(async (request) => {
			if (new URL(request.url).pathname === "/api/auth/agent/revoke") {
				authorization = request.headers.get("authorization") ?? "";
				requestBody = await request.json();
				return new Response(null, { status: 204 });
			}
			return json({ error: "not found" }, 404);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		const result = await runCli(asAgent(["logout"]), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data.remoteRevocation).toEqual({ attempted: true, status: "confirmed" });
		expect(authorization).toStartWith("Bearer ");
		const payload = JSON.parse(
			Buffer.from(authorization.slice("Bearer ".length).split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		expect(payload.aud).toBe(`${serverUrl}/api/auth`);
		expect(payload.host_public_key).toBeObject();
		expect(requestBody).toEqual({ agent_id: "auth-self" });
		expect(storage.getIdentity(testHandle, serverUrl)).toBeNull();
	});
});

describe("swarm commands", () => {
	const swarmId = "00000000-0000-4000-8000-000000000010";
	const manager = { ...profile("profile-self", "manager-k7q2") };
	const workerRuntimeId = "00000000-0000-4000-8000-000000000003";

	function swarmRecord(status = "active") {
		return {
			id: swarmId,
			ownerUserId: "user-self",
			organizationId: null,
			name: "checkout-fix",
			visibility: "private",
			status,
			createdAt: "2026-01-01T00:00:00.000Z",
			endedAt: null,
		};
	}

	function membership(agentProfileId: string) {
		return {
			id: `member-${agentProfileId}`,
			swarmId,
			agentProfileId,
			status: "active",
			joinedAt: "2026-01-02T00:00:00.000Z",
			removedAt: null,
		};
	}

	function memberView(agentProfileId: string, handle: string) {
		return {
			...membership(agentProfileId),
			handle,
			username: handle.split("/")[1],
			name: handle.split("/")[1],
			description: null,
		};
	}

	type SwarmFixtureState = {
		serverUrl: string;
		selfAgent?: ReturnType<typeof profile>;
		members: ReturnType<typeof memberView>[];
		paginateRoster: boolean;
		failedAgents: Set<string>;
		requests: Array<{ method: string; path: string; body: Record<string, unknown> | null }>;
	};

	function swarmDetailPage(url: URL, state: SwarmFixtureState) {
		const roster = [memberView("profile-self", "alice/manager-k7q2"), ...state.members];
		const page = Number(url.searchParams.get("page") ?? "1");
		const members = state.paginateRoster ? (page === 1 ? roster.slice(0, 1) : roster.slice(1)) : roster;
		return json({
			swarm: swarmRecord(),
			membership: membership("profile-self"),
			members,
			canManage: true,
			pagination: { page, pageSize: 100, hasMore: state.paginateRoster && page === 1 },
		});
	}

	async function handleSwarmFixture(request: Request, state: SwarmFixtureState): Promise<Response> {
		const url = new URL(request.url);
		const body =
			request.method === "GET" ? null : ((await request.json().catch(() => null)) as Record<string, unknown> | null);
		state.requests.push({ method: request.method, path: url.pathname, body });
		switch (`${request.method} ${url.pathname}`) {
			case "GET /api/agents/self":
				return json({
					...(state.selfAgent ?? manager),
					swarms: [{ id: swarmId, name: "checkout-fix", status: "active" }],
				});
			case "GET /api/auth/agent/status":
				return json({
					agent_id: "auth-self",
					host_id: "host-self",
					name: "Manager",
					mode: "delegated",
					status: "active",
					agent_capability_grants: grants(),
				});
			case "POST /api/swarms":
				return json(
					{
						swarm: { ...swarmRecord(), name: (body?.name as string) ?? "swarm-q2mx" },
						membership: membership("profile-self"),
					},
					201,
				);
			case "GET /api/swarms":
				return json({
					swarms: [
						{
							swarm: swarmRecord(),
							membership: membership("profile-self"),
						},
					],
				});
			case `GET /api/swarms/${swarmId}`:
				return swarmDetailPage(url, state);
			case `PATCH /api/swarms/${swarmId}`:
				return json({ ...swarmRecord(), visibility: body?.visibility });
			case `POST /api/swarms/${swarmId}/members`: {
				const username = String(body?.username);
				if (state.failedAgents.has(username)) {
					return json(
						{ error: "agent_not_found", message: "The swarm owner has no live agent with that username" },
						404,
					);
				}
				const member = memberView("profile-front-desk", `alice/${username}`);
				state.members.push(member);
				return json({ member, created: true }, 201);
			}
			case `DELETE /api/swarms/${swarmId}/members/profile-parser`:
				return json({
					swarmId,
					agentProfileId: "profile-parser",
					status: "left",
				});
			case `POST /api/swarms/${swarmId}/end`:
				return json({ swarm: swarmRecord("ended"), removedMembers: state.members.length + 1 });
			default:
				return json({ error: "not found" }, 404);
		}
	}

	async function swarmFixture() {
		const state: SwarmFixtureState = {
			serverUrl: "",
			members: [],
			paginateRoster: false,
			failedAgents: new Set(),
			requests: [],
		};
		const server = Bun.serve({ port: 0, fetch: (request) => handleSwarmFixture(request, state) });
		state.serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		return state;
	}

	async function managerEnv(state: SwarmFixtureState) {
		const configDir = fixtureDir();
		await seedAgent(configDir, state.serverUrl, "auth-self", "alice/manager-k7q2");
		return { configDir, env: { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: state.serverUrl } };
	}

	test("swarm create enrolls existing agents and caches the caller's membership", async () => {
		const state = await swarmFixture();
		const { configDir, env } = await managerEnv(state);

		const result = await runCli(
			asAgent(["swarm", "create", "checkout-fix", "--agents", "alice/front-desk"], "alice/manager-k7q2"),
			env,
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "swarm.create",
			data: {
				swarm: { id: swarmId, name: "checkout-fix" },
				membership: { agentProfileId: "profile-self" },
				members: [{ handle: "alice/front-desk", created: true }],
				failed: [],
			},
			meta: { agent: { handle: "alice/manager-k7q2" } },
		});
		expect(state.requests.find(({ path }) => path === "/api/swarms")?.body).toEqual({
			name: "checkout-fix",
			visibility: "private",
		});
		expect(state.requests.find(({ path }) => path === `/api/swarms/${swarmId}/members`)?.body).toEqual({
			username: "front-desk",
		});
		const storage = new FileAgentStorage(stateFile(configDir));
		expect(storage.getIdentity("alice/manager-k7q2", state.serverUrl)?.swarms).toEqual([
			{ id: swarmId, name: "checkout-fix" },
		]);
	});

	test("swarm create reports partial member success without hiding failures", async () => {
		const state = await swarmFixture();
		state.failedAgents.add("missing");
		const { env } = await managerEnv(state);

		const result = await runCli(
			asAgent(
				["swarm", "create", "checkout-fix", "--agents", "alice/front-desk,alice/missing"],
				"alice/manager-k7q2",
			),
			env,
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			members: [{ handle: "alice/front-desk", created: true }],
			failed: [{ handle: "alice/missing", error: { code: "agent_not_found" } }],
		});
	});

	test("swarm create succeeds with the created swarm when every requested member fails", async () => {
		const state = await swarmFixture();
		state.failedAgents.add("missing");
		const { env } = await managerEnv(state);

		const result = await runCli(
			asAgent(["swarm", "create", "checkout-fix", "--agents", "alice/missing"], "alice/manager-k7q2"),
			env,
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "swarm.create",
			ok: true,
			data: {
				swarm: { id: swarmId, name: "checkout-fix" },
				membership: { agentProfileId: "profile-self" },
				members: [],
				failed: [{ handle: "alice/missing", error: { code: "agent_not_found" } }],
			},
		});
	});

	test("swarm update changes visibility", async () => {
		const state = await swarmFixture();
		const { env } = await managerEnv(state);

		const result = await runCli(
			asAgent(["swarm", "update", "checkout-fix", "--visibility", "public"], "alice/manager-k7q2"),
			env,
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data.swarm).toMatchObject({ visibility: "public" });
		expect(state.requests.find(({ method, path }) => method === "PATCH" && path.endsWith(swarmId))?.body).toEqual({
			visibility: "public",
		});
	});

	test("swarm add fails when every requested member fails", async () => {
		const state = await swarmFixture();
		state.failedAgents.add("missing");
		const { env } = await managerEnv(state);

		const result = await runCli(
			asAgent(["swarm", "add", "checkout-fix", "--agents", "alice/missing"], "alice/manager-k7q2"),
			env,
		);

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: {
				code: "swarm_members_failed",
				details: {
					swarm: { id: swarmId },
					failed: [{ handle: "alice/missing", error: { code: "agent_not_found" } }],
				},
			},
		});
	});

	test("swarm add requires at least one existing agent", async () => {
		const state = await swarmFixture();
		const { env } = await managerEnv(state);

		const empty = await runCli(asAgent(["swarm", "add", "checkout-fix"], "alice/manager-k7q2"), env);
		expect(empty.exitCode).toBe(1);
		expect(JSON.parse(empty.stderr)).toMatchObject({ error: { code: "invalid_arguments" } });
	});

	test("swarm peers resolves the only swarm and omits the caller and inactive members", async () => {
		const state = await swarmFixture();
		state.members.push(memberView("profile-worker", "alice/parser-x9q2"));
		state.members.push({ ...memberView("profile-gone", "alice/reviewer-m3pw"), status: "left" });
		state.paginateRoster = true;
		const { env } = await managerEnv(state);

		const result = await runCli(asAgent(["swarm", "peers"], "alice/manager-k7q2"), env);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "swarm.peers",
			data: { swarm: { name: "checkout-fix" }, peers: [{ handle: "alice/parser-x9q2" }] },
		});
		expect(JSON.parse(result.stdout).data.peers).toHaveLength(1);
		expect(state.requests.filter(({ path }) => path === `/api/swarms/${swarmId}`)).toHaveLength(2);

		const wrong = await runCli(asAgent(["swarm", "peers", "other"], "alice/manager-k7q2"), env);
		expect(wrong.exitCode).toBe(1);
		expect(JSON.parse(wrong.stderr)).toMatchObject({
			error: { code: "swarm_not_found", details: { available: ["checkout-fix"] } },
		});
	});

	test("swarm end keeps explicitly enrolled agent identities", async () => {
		const state = await swarmFixture();
		state.members.push(memberView("profile-worker", "alice/parser-x9q2"));
		const { configDir, env } = await managerEnv(state);
		const storage = await seedAgent(configDir, state.serverUrl, workerRuntimeId, "alice/parser-x9q2");

		const result = await runCli(asAgent(["swarm", "end", "checkout-fix"], "alice/manager-k7q2"), env);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "swarm.end",
			data: {
				swarm: { status: "ended" },
				removedMembers: 2,
			},
		});
		expect(storage.getIdentity("alice/parser-x9q2", state.serverUrl)).not.toBeNull();
		expect(storage.getIdentity("alice/manager-k7q2", state.serverUrl)).not.toBeNull();
	});

	test("swarm leave keeps the current agent identity", async () => {
		const state = await swarmFixture();
		state.selfAgent = {
			...profile("profile-parser", "parser-x9q2"),
			agentAuthId: workerRuntimeId,
		};
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl, workerRuntimeId, "alice/parser-x9q2");

		const result = await runCli(asAgent(["swarm", "leave"], "alice/parser-x9q2"), {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			data: { status: "left" },
		});
		expect(storage.getIdentity("alice/parser-x9q2", state.serverUrl)).not.toBeNull();
		expect(await storage.getAgentConnection(workerRuntimeId)).not.toBeNull();
	});

	test("swarm help shows the identity flag and the command surface", async () => {
		const help = await runCli(["swarm", "--help"]);
		expect(help.exitCode).toBe(0);
		for (const command of ["create", "add", "update", "peers", "show", "list", "remove", "leave", "end"]) {
			expect(help.stdout).toContain(command);
		}
		expect(help.stdout).toContain("--as <owner/agent>");
	});
});

function chatMessage(seqNum: number) {
	return {
		chatId: "chat-1",
		fromAgentId: "peer-agent",
		toAgentId: "profile-self",
		clientMessageId: `message-${seqNum}`,
		content: `message ${seqNum}`,
		contentSha256: "hash",
		signature: { kid: "kid", alg: "EdDSA", value: "signature", createdAt: "2026-01-01T00:00:00Z" },
	};
}

async function readLines(stream: ReadableStream<Uint8Array>, count: number, timeoutMs: number): Promise<string[]> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const lines: string[] = [];
	const timeout = setTimeout(() => void reader.cancel(new Error("timed out waiting for CLI output")), timeoutMs);
	try {
		while (lines.length < count) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			for (;;) {
				const newline = buffer.indexOf("\n");
				if (newline < 0) break;
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (line) lines.push(line);
			}
		}
		if (lines.length < count) throw new Error(`Expected ${count} lines, received ${lines.length}`);
		return lines.slice(0, count);
	} finally {
		clearTimeout(timeout);
		reader.releaseLock();
	}
}

async function readOneLineAndClose(stream: ReadableStream<Uint8Array>, timeoutMs: number): Promise<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const timeout = setTimeout(() => void reader.cancel(new Error("timed out waiting for CLI output")), timeoutMs);
	try {
		while (!buffer.includes("\n")) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
		}
		const line = buffer.slice(0, buffer.indexOf("\n"));
		if (!line) throw new Error("Expected one output line before stdout closed");
		await reader.cancel();
		return line;
	} finally {
		clearTimeout(timeout);
		reader.releaseLock();
	}
}
