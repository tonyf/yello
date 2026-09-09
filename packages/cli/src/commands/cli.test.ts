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

function profile(id = "profile-self") {
	return {
		id,
		kind: "ephemeral",
		name: "Test agent",
		username: "test-agent",
		handle: "alice/test-agent",
		description: null,
		image: null,
		visibility: "private",
		userId: "user-self",
		organizationId: null,
		agentAuthId: "auth-self",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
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

async function seedAgent(configDir: string, serverUrl: string, agentId = "auth-self") {
	const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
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
	storage.setSession("default", agentId, serverUrl);
	return storage;
}

async function runCli(args: string[], env: Record<string, string> = {}) {
	const proc = Bun.spawn(["bun", "src/index.ts", ...args], {
		cwd: packageRoot,
		env: {
			...process.env,
			AI_AGENT: "test",
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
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

describe("onboard command", () => {
	test.each([
		false,
		true,
	])("prints the fetched guide without login or an output wrapper (redirect: %s)", async (redirect) => {
		const markdown = readFileSync(join(packageRoot, "..", "web", "public", "onboarding.md"), "utf-8");
		const requests: Array<{ path: string; method: string; authorization: string | null }> = [];
		const serverUrl = await fixtureServer((request) => {
			const path = new URL(request.url).pathname;
			requests.push({ path, method: request.method, authorization: request.headers.get("authorization") });
			if (redirect && path === "/onboarding.md") {
				return new Response(null, { status: 302, headers: { location: "/guide.md" } });
			}
			return new Response(markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
		});
		const result = await runCli(["onboard"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: `${serverUrl}/`,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toBe(markdown);
		expect(result.stderr).toBe("");
		expect(requests).toEqual(
			(redirect ? ["/onboarding.md", "/guide.md"] : ["/onboarding.md"]).map((path) => ({
				path,
				method: "GET",
				authorization: null,
			})),
		);
	});

	test.each([404, 503])("reports HTTP %s without printing the error response as a guide", async (status) => {
		const serverUrl = await fixtureServer(() => new Response("Guide unavailable", { status }));
		const result = await runCli(["onboard"], { YELLO_SERVER_URL: serverUrl });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "onboard_failed",
			message: `Could not download the Yello onboarding guide (HTTP ${status}).`,
			status,
		});
	});

	test("rejects an empty guide", async () => {
		const serverUrl = await fixtureServer(() => new Response(" \n"));
		const result = await runCli(["onboard"], { YELLO_SERVER_URL: serverUrl });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "onboard_failed",
			message: "The Yello onboarding guide is empty.",
		});
	});

	test("reports connection failures without printing a partial guide", async () => {
		const server = Bun.serve({ port: 0, fetch: () => new Response() });
		const serverUrl = `http://127.0.0.1:${server.port}`;
		await server.stop(true);
		const result = await runCli(["onboard"], { YELLO_SERVER_URL: serverUrl });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "onboard_failed",
			message: expect.stringContaining("Could not download the Yello onboarding guide:"),
		});
	});

	test("shows command help without fetching the guide", async () => {
		const paths: string[] = [];
		const serverUrl = await fixtureServer((request) => {
			paths.push(new URL(request.url).pathname);
			return new Response("Unexpected request", { status: 500 });
		});
		const result = await runCli(["onboard", "--help"], { YELLO_SERVER_URL: serverUrl });
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("yello onboard");
		expect(result.stdout).toContain("Fetch and print the onboarding guide as Markdown");
		expect(paths).toEqual([]);
	});
});

describe("completed swarm inspection", () => {
	const firstId = "00000000-0000-4000-8000-000000000101";
	const secondId = "00000000-0000-4000-8000-000000000102";
	function entry(id: string, status = "ended") {
		return {
			swarm: { id, name: "checkout-fix", status, visibility: "public" },
			membership: { status: status === "active" ? "active" : "removed" },
		};
	}
	function swarmListPage(url: URL, entries: ReturnType<typeof entry>[], paginated: boolean, page: number) {
		const visible =
			url.searchParams.get("status") === "active"
				? entries.filter((item) => item.swarm.status === "active")
				: entries;
		return json({
			data: paginated ? visible.slice(page - 1, page) : visible,
			pagination: { page, pageSize: 100, hasMore: paginated && page < visible.length },
		});
	}

	async function inspect(args: string[], entries: ReturnType<typeof entry>[], paginated = false) {
		const requests: RecordedRequest[] = [];
		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			if (!url.pathname.startsWith("/api/swarms")) return handleCommandFixture(request, requests);
			requests.push({ method: request.method, path: url.pathname, query: url.search, body: null });
			const page = Number(url.searchParams.get("page") ?? "1");
			if (url.pathname === "/api/swarms") return swarmListPage(url, entries, paginated, page);
			const selected = entries.find((item) => url.pathname.endsWith(item.swarm.id));
			if (!selected) return json({ error: "swarm_not_found", message: "Swarm not found" }, 404);
			return json({
				...selected,
				members: [{ handle: `alice/member-${page}`, status: "removed" }],
				canManage: false,
				pagination: { page, pageSize: 100, hasMore: paginated && page === 1 },
			});
		});
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const result = await runCli(["swarm", "show", ...args], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		return { ...result, requests: requests.filter((request) => request.path.startsWith("/api/swarms")) };
	}

	test("fetches an exact ended UUID directly and each member page once", async () => {
		const result = await inspect([firstId], [entry(firstId)], true);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.requests.map((request) => request.path)).toEqual([
			`/api/swarms/${firstId}`,
			`/api/swarms/${firstId}`,
		]);
		expect(result.requests.map((request) => request.query)).toEqual(["?page=1&pageSize=100", "?page=2&pageSize=100"]);
		expect(JSON.parse(result.stdout).data.members).toHaveLength(2);
	});

	test("resolves a unique ended name", async () => {
		const result = await inspect(["checkout-fix"], [entry(firstId)]);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.requests[0]?.query).toContain("status=all");
		expect(JSON.parse(result.stdout).data.swarm.id).toBe(firstId);
	});

	test("prefers the active swarm when names are reused across pages", async () => {
		const result = await inspect(["checkout-fix"], [entry(firstId), entry(secondId, "active")], true);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data.swarm.id).toBe(secondId);
	});

	test("reports IDs when several ended swarms share a name", async () => {
		const result = await inspect(["checkout-fix"], [entry(firstId), entry(secondId)], true);
		expect(result.exitCode).toBe(1);
		const error = JSON.parse(result.stderr).error;
		expect(error.code).toBe("swarm_ambiguous");
		expect(error.message).toContain(firstId);
		expect(error.message).toContain(secondId);
	});

	test("omitted names still select active swarms only", async () => {
		const result = await inspect([], [entry(firstId), entry(secondId, "active")]);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.requests[0]?.query).toContain("status=active");
		expect(JSON.parse(result.stdout).data.swarm.id).toBe(secondId);
	});

	test("preserves detail authorization errors for exact IDs", async () => {
		const result = await inspect([firstId], []);
		expect(result.exitCode).toBe(1);
		expect(result.requests).toHaveLength(1);
		expect(JSON.parse(result.stderr).error.code).toBe("swarm_not_found");
	});
});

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
	verificationUriComplete = `${serverUrl}/device/approve?code=ABCD`,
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
					verification_uri_complete: verificationUriComplete,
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
			return json({
				...profile("profile-new"),
				kind: profileUsername === "test-agent" ? "ephemeral" : "persistent",
				username: profileUsername,
				handle: `alice/${profileUsername}`,
				agentAuthId: "auth-new",
			});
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
		for (const command of [
			"login",
			"logout",
			"whoami",
			"agent",
			"profile",
			"connections",
			"chats",
			"swarm",
			"onboard",
			"skill",
		]) {
			expect(help.stdout).toContain(command);
		}
		for (const removed of ["orgs", "gateway", "connection-requests", "--llms"]) {
			expect(help.stdout).not.toContain(removed);
		}
		const loginHelp = await runCli(["login", "--help"]);
		expect(loginHelp.exitCode).toBe(0);
		expect(loginHelp.stdout).not.toContain("--restart");
		expect(loginHelp.stdout).toContain("--agent");
		expect(loginHelp.stdout).toContain("--headless");
		expect(loginHelp.stdout).toContain("Human login only (no --agent or --as)");
		expect(loginHelp.stdout).toContain("Agent login only (--agent or --as)");
		expect(loginHelp.stdout).toContain("closed by default");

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
		expect(agentStorage.getSession("default", serverUrl)?.agentId).toBe("auth-self");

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
		expect(agentStorage.getSession("default", serverUrl)?.agentId).toBe("auth-self");
	});

	test("whoami --agent selects the saved agent identity", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const result = await runCli(["whoami", "--agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "whoami",
			data: { identity: "agent", agent: { username: "test-agent" } },
		});
	});

	test("--as selects saved credentials for swarm commands", async () => {
		const requests: RecordedRequest[] = [];
		const serverUrl = await fixtureServer(async (request) => {
			const url = new URL(request.url);
			if (url.pathname === "/api/swarms") {
				requests.push({ method: request.method, path: url.pathname, query: url.search, body: null });
				return json({
					data: [
						{
							swarm: { id: "swarm-1", name: "checkout-fix", status: "active", visibility: "private" },
							membership: { status: "active" },
						},
					],
					pagination: { page: 1, pageSize: 100, hasMore: false },
				});
			}
			return handleCommandFixture(request, requests);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		storage.setIdentity("alice/test-agent", "auth-self", serverUrl, {
			name: "Test agent",
			kind: "ephemeral",
		});

		const result = await runCli(["--as", "alice/test-agent", "swarm", "list"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "swarm.list",
			data: { swarms: [{ swarm: { name: "checkout-fix" } }] },
			meta: { handle: "alice/test-agent" },
		});
		expect(requests).toContainEqual({
			method: "GET",
			path: "/api/swarms",
			query: "?status=active&page=1&pageSize=100",
			body: null,
		});
	});

	test("login rejects flags belonging to the other identity mode", async () => {
		for (const args of [
			["login", "--headless", "--name", "Worker"],
			["login", "--open"],
			["login", "--agent", "--headless"],
		]) {
			const result = await runCli(args);
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_arguments" } });
		}
	});

	test("headless agent login explains both identity selectors and the browser default", async () => {
		for (const args of [
			["login", "--agent", "--headless"],
			["--as", "alice/research-agent", "login", "--headless"],
		]) {
			const result = await runCli(args, { YELLO_CONFIG_DIR: fixtureDir() });
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr)).toMatchObject({
				error: {
					code: "invalid_arguments",
					message:
						"--headless is for human login only (without --agent or --as). Agent login does not open a browser unless --open is passed; omit --headless.",
				},
			});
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
			["chats", "read", "chat-1", "--no-checkpoint=true"],
			["--help=false"],
			["--version=false"],
			["chats", "read", "--help=false"],
			["chats", "read", "--version=false"],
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
			const result = await runCli(args, env);
			expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({ formatVersion: 2, ok: true });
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

		const result = await runCli(["profile", "@peer", "--pretty"], {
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

		const result = await runCli(["profile", "@peer", "--pretty"], {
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

		const pretty = await runCli(["profile", "@peer", "--pretty"], env);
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

		const structured = await runCli(["profile", "@peer", "--no-pretty"], env);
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

		const result = await runCli(["agent", "update", "--public"], {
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
			["agent", "update", "--name", "Investigator", "--description", "Checking checkout logs"],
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
		const result = await runCli(["chats", "send", "chat-1", "hello"], {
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
		const result = await runCli(["chats", "read", "chat-1"], {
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

		const result = await runCli(["chats", "read", "chat-1"], {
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
		const proc = Bun.spawn(["bun", "src/index.ts", "chats", "read", "chat-1"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				CODEX_THREAD_ID: "",
				CLAUDE_CODE_SESSION_ID: "",
				YELLO_AGENT_SESSION: "",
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
		const proc = Bun.spawn(["bun", "src/index.ts", "chats", "read", "chat-1", "--follow"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				CODEX_THREAD_ID: "",
				CLAUDE_CODE_SESSION_ID: "",
				YELLO_AGENT_SESSION: "",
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
		const proc = Bun.spawn(["bun", "src/index.ts", "chats", "read", "chat-1", "--follow"], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				CODEX_THREAD_ID: "",
				CLAUDE_CODE_SESSION_ID: "",
				YELLO_AGENT_SESSION: "",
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

	test("login emits approval NDJSON and binds the exact explicit session", async () => {
		let serverUrl = "";
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			fetch: (request) => handleSuccessfulLoginFixture(request, serverUrl, capabilityCursors),
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));
		const configDir = fixtureDir();
		const result = await runCli(["login", "--agent", "--name", "Worker", "--session", "worker-1"], {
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
			type: "login.approval_required",
			data: { identity: "agent", userCode: "ABCD" },
		});
		expect(lines[1]).toMatchObject({
			formatVersion: 2,
			command: "login",
			ok: true,
			data: {
				identity: "agent",
				session: { requiredEnvironment: { YELLO_AGENT_SESSION: "worker-1" } },
			},
		});
		expect(capabilityCursors).toEqual([null, "workflow-page-2"]);
		const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
		expect(storage.getSession("explicit:worker-1", serverUrl)).toMatchObject({ agentId: "auth-new" });
		expect(storage.getSession("explicit:worker-1", serverUrl)?.approvalExpiresAt).toBeUndefined();
		expect(existsSync(join(configDir, "credentials.json"))).toBe(false);
		expect(await storage.getHostIdentity()).not.toBeNull();
		expect(await storage.getAgentConnection("auth-new")).not.toBeNull();
	});

	test("login waits for agent authentication to become ready after approval", async () => {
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

		const result = await runCli(["login", "--agent", "--name", "Worker"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(profileCalls).toBe(2);
		expect(JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
			command: "login",
			data: { authorized: true, alreadyAuthorized: false },
		});
	});

	test("profile-targeted login carries the persistent profile into browser approval", async () => {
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
		const result = await runCli(["--as", " Alice/Research-Agent ", "login"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const approval = JSON.parse(result.stdout.trim().split("\n")[0] ?? "{}");
		expect(approval.data).toMatchObject({
			profile,
			verificationUriComplete: `${serverUrl}/device/approve?code=ABCD&profile=${profile}`,
		});
		expect(registrationBody).toMatchObject({
			binding_message: `Bind this runtime to persistent profile "${profile}".`,
		});
	});

	test("profile-targeted login rejects a cross-origin approval URL before appending the profile", async () => {
		let serverUrl = "";
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				return handleSuccessfulLoginFixture(
					request,
					serverUrl,
					capabilityCursors,
					"research-agent",
					"https://attacker.example/collect?code=ABCD",
				);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));

		const result = await runCli(["--as", "alice/research-agent", "login"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_approval_url" } });
		expect(result.stdout).not.toContain("attacker.example");
		expect(result.stdout).not.toContain("profile=research-agent");
	});

	test("profile-targeted login rejects a same-origin URL for a different route", async () => {
		let serverUrl = "";
		const capabilityCursors: Array<string | null> = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				return handleSuccessfulLoginFixture(
					request,
					serverUrl,
					capabilityCursors,
					"research-agent",
					`${serverUrl}/collect?code=ABCD`,
				);
			},
		});
		serverUrl = `http://127.0.0.1:${server.port}`;
		cleanup.push(() => server.stop(true));

		const result = await runCli(["--as", "alice/research-agent", "login"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_approval_url" } });
		expect(result.stdout).not.toContain("profile=research-agent");
	});

	test("profile-targeted login rejects the shared username contract before connecting", async () => {
		const invalid = await runCli(["--as", "alice/-not-valid", "login"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: "http://127.0.0.1:1",
		});
		expect(JSON.parse(invalid.stderr)).toMatchObject({ error: { code: "invalid_agent_handle" } });
	});

	test("profile-targeted login replaces an active runtime that is no longer bound", async () => {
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
		storage = await seedAgent(configDir, serverUrl);
		storage.setIdentity("alice/research-agent", "auth-self", serverUrl, { kind: "persistent" });

		const result = await runCli(["--as", "alice/research-agent", "login"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(retainedDuringRegistration).toBe(true);
		expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId).toBe("auth-new");
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
	});

	test("agent create mints a named identity and preserves its assigned session without approval", async () => {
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
					case "/api/auth/agent/status":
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
							{
								...profile("profile-new"),
								username: body?.username,
								handle: `alice/${body?.username}`,
								agentAuthId: body?.agentId,
							},
							201,
						);
					case "/api/agents/self":
						return json({
							...profile("profile-new"),
							username: "cli-worker",
							handle: "alice/cli-worker",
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

		const result = await runCli(["agent", "create", "--name", "Worker", "--username", "cli-worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).not.toContain("approval_required");
		const created = JSON.parse(result.stdout);
		const session = created.data.session.requiredEnvironment.YELLO_AGENT_SESSION as string;
		expect(created).toMatchObject({
			command: "agent.create",
			data: {
				agent: { username: "cli-worker", handle: "alice/cli-worker" },
				session: { requiredEnvironment: { YELLO_AGENT_SESSION: expect.any(String) } },
			},
		});
		expect(
			new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json")).getSession(
				`explicit:${session}`,
				serverUrl,
			)?.agentId,
		).toBe("00000000-0000-4000-8000-000000000003");
		expect(requests.find(({ path }) => path === "/api/auth/host/create")?.body).toMatchObject({
			default_capabilities: activeCapabilities,
		});
		expect(requests.find(({ path }) => path === "/api/auth/agent/register")?.body).not.toHaveProperty(
			"force_approval",
		);
		expect(requests.find(({ path }) => path === "/api/agents/ephemeral/bootstrap")?.body).toEqual({
			agentId: "00000000-0000-4000-8000-000000000003",
			username: "cli-worker",
		});

		const assigned = await runCli(["whoami", "--agent"], {
			YELLO_AGENT_SESSION: session,
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(assigned.exitCode, assigned.stderr).toBe(0);
		expect(JSON.parse(assigned.stdout)).toMatchObject({
			data: { agent: { handle: "alice/cli-worker" } },
		});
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

		const result = await runCli(["login", "--agent"], {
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
		const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.getSession("default", serverUrl)).toBeNull();
	});

	test("login capability discovery fails closed on list errors and invalid pagination", async () => {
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

			const result = await runCli(["login", "--agent"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: state.serverUrl,
			});

			expect(result.exitCode).toBe(1);
			expect(JSON.parse(result.stderr)).toMatchObject({
				error: { code: "capability_discovery_failed", details: { serverUrl: state.serverUrl } },
			});
			expect(state.capabilityCalls).toBe(scenario.expectedCapabilityCalls);
			expect(state.registerCalls).toBe(0);
			const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
			expect(await storage.getHostIdentity()).toBeNull();
			expect(await storage.listAgentConnections()).toEqual([]);
			expect(storage.getSession("default", state.serverUrl)).toBeNull();
		}
	});

	test("login times out a stalled capability response body without creating identity state", async () => {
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

		const result = await runCli(["login", "--agent"], {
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
		const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.getSession("default", serverUrl)).toBeNull();
	}, 20_000);

	test("custom login capabilities still require profile:read during preflight", async () => {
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

		const result = await runCli(["login", "--agent", "--capability", "custom:run"], {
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
		const storage = new FileAgentStorage(join(configDir, "agent-auth-v2", "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
	});

	test("login retries a transient authentication race when reusing an approved agent", async () => {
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

		const result = await runCli(["login", "--agent"], {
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

	test("login preserves an active identity when requested capabilities are missing", async () => {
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
		const result = await runCli(["login", "--agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: { code: "capabilities_missing", details: { agentId: "auth-self" } },
		});
		expect(mutationCalls).toBe(0);
		expect(storage.getSession("default", serverUrl)?.agentId).toBe("auth-self");
		expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
	});

	test("login replaces an abandoned pending identity without legacy expiry inference", async () => {
		const state = await pendingReplacementFixture();
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);
		await seedAgent(configDir, "https://other.example", "auth-other");

		const result = await runCli(["login", "--agent", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const lines = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(lines.map((line) => line.type ?? line.command)).toEqual([
			"login.authorization_replaced",
			"login.approval_required",
			"login",
		]);
		expect(lines[0]).toMatchObject({
			data: {
				previousAgentId: "auth-self",
				reason: "missing_expiry",
				remoteRevocation: { attempted: true, status: "confirmed" },
			},
		});
		expect(state.revokeCalls).toBe(1);
		expect(state.registerCalls).toBe(1);
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
		expect(storage.getSession("default", state.serverUrl)?.agentId).toBe("auth-new");
		expect(storage.getSession("default", "https://other.example")?.agentId).toBe("auth-other");
		expect(await storage.getAgentConnection("auth-other")).not.toBeNull();
	});

	test("login reports a failed expired-request revoke and continues with fresh approval", async () => {
		const state = await pendingReplacementFixture(503);
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);
		storage.setSession("default", "auth-self", state.serverUrl, {
			approvalExpiresAt: new Date(Date.now() - 1_000).toISOString(),
		});

		const result = await runCli(["login", "--agent", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const replacement = JSON.parse(result.stdout.split("\n")[0] ?? "");
		expect(replacement).toMatchObject({
			type: "login.authorization_replaced",
			data: {
				reason: "approval_expired",
				remoteRevocation: {
					attempted: true,
					status: "failed",
					error: { code: "http_503", status: 503 },
				},
			},
		});
		expect(state.revokeCalls).toBe(1);
		expect(state.registerCalls).toBe(1);
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
		expect(storage.getSession("default", state.serverUrl)?.agentId).toBe("auth-new");
	});

	test("login replaces a still-valid pending identity by default", async () => {
		const state = await pendingReplacementFixture();
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);
		storage.setSession("default", "auth-self", state.serverUrl, {
			approvalExpiresAt: new Date(Date.now() + 60_000).toISOString(),
		});

		const result = await runCli(["login", "--agent", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout.split("\n")[0] ?? "")).toMatchObject({
			type: "login.authorization_replaced",
			data: { reason: "approval_pending" },
		});
		expect(state.revokeCalls).toBe(1);
		expect(state.registerCalls).toBe(1);
	});

	test("login discards a claimed identity as terminal without revoking it", async () => {
		const state = await pendingReplacementFixture(200, "claimed");
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, state.serverUrl);

		const result = await runCli(["login", "--agent", "--name", "Worker"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: state.serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).not.toContain("login.authorization_replaced");
		expect(state.revokeCalls).toBe(0);
		expect(state.registerCalls).toBe(1);
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
		expect(storage.getSession("default", state.serverUrl)?.agentId).toBe("auth-new");
	});

	test("login preserves an active identity while its Yello profile is not yet bound", async () => {
		let profileCalls = 0;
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
					agent_capability_grants: grants(),
				});
			}
			if (url.pathname === "/api/agents/self") {
				profileCalls += 1;
				return json({ code: "profile_not_bound", message: "Complete the browser username retry." }, 401);
			}
			if (request.method !== "GET") mutationCalls += 1;
			return json({ error: "unexpected" }, 500);
		});
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		const result = await runCli(["login", "--agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			error: { code: "profile_not_bound", status: 401 },
		});
		expect(profileCalls).toBe(1);
		expect(mutationCalls).toBe(0);
		expect(storage.getSession("default", serverUrl)?.agentId).toBe("auth-self");
		expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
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
		const result = await runCli(["logout", "--agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			loggedOut: true,
			remoteRevocation: { attempted: true, status: "failed", error: { code: "http_503", status: 503 } },
		});
		expect(revokeCalls).toBe(1);
		expect(storage.getSession("default", serverUrl)).toBeNull();
		expect(await storage.getAgentConnection("auth-self")).toBeNull();
	});

	test("logout clears only the current server binding for a shared harness session", async () => {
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
		expect(storage.getSession("default", serverA)?.agentId).toBe("auth-a");
		expect(storage.getSession("default", serverB)?.agentId).toBe("auth-b");

		const result = await runCli(["logout", "--agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverA,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(serverARevokes).toBe(1);
		expect(serverBRevokes).toBe(0);
		expect(storage.getSession("default", serverA)).toBeNull();
		expect(await storage.getAgentConnection("auth-a")).toBeNull();
		expect(storage.getSession("default", serverB)?.agentId).toBe("auth-b");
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
		const result = await runCli(["logout", "--agent"], {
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
		expect(storage.getSession("default", serverUrl)).toBeNull();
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

async function namedIdentityFixture(options: { human?: boolean; expired?: boolean; mismatch?: boolean } = {}) {
	const requests: string[] = [];
	const workerUsername = options.mismatch ? "another-worker" : "worker";
	const workerStatus = options.expired ? "expired" : "active";
	const serverUrl = await fixtureServer(async (request) => {
		const url = new URL(request.url);
		requests.push(url.pathname);
		if (url.pathname === "/api/auth/agent/status")
			return json({
				agent_id: url.searchParams.get("agent_id"),
				host_id: "host-self",
				name: "Worker",
				mode: "delegated",
				status: workerStatus,
				agent_capability_grants: [{ capability: "profile:read", status: "active" }],
			});
		if (url.pathname === "/api/agents/self")
			return json({
				...profile("profile-worker"),
				username: workerUsername,
				handle: `alice/${workerUsername}`,
				agentAuthId: "auth-worker",
			});
		if (url.pathname === "/api/auth/agent/revoke" || url.pathname === "/api/auth/sign-out")
			return json({ success: true });
		if (url.pathname === "/api/auth/get-session") return json(humanSession());
		return json({ error: "unexpected_request" }, 500);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	const coordinator = await storage.getAgentConnection("auth-self");
	if (!coordinator) throw new Error("Missing fixture coordinator");
	await storage.setAgentConnection("auth-worker", {
		...coordinator,
		agentId: "auth-worker",
		capabilityGrants: [{ capability: "profile:read", status: "active" }],
	});
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { kind: "ephemeral" });
	storage.setIdentity("alice/worker", "auth-worker", serverUrl, { kind: "ephemeral" });
	storage.setSession("explicit:worker-session", "auth-worker", serverUrl);
	const human = new FileHumanCredentialStorage(join(configDir, "credentials.json"));
	if (options.human)
		human.set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
		});
	return { storage, human, serverUrl, requests, env: { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl } };
}

describe("identity selection contract", () => {
	test("named login reuses limited worker grants and preserves human and coordinator bindings", async () => {
		const f = await namedIdentityFixture({ human: true });
		const human = f.human.get(f.serverUrl);
		const coordinator = f.storage.getSession("default", f.serverUrl);
		const workerSession = f.storage.getSession("explicit:worker-session", f.serverUrl);
		const result = await runCli(["--as", "alice/worker", "login", "--session", "ignored"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			alreadyAuthorized: true,
			handle: "alice/worker",
			session: { source: "identity" },
		});
		expect(JSON.parse(result.stdout).data.session.requiredEnvironment).toBeUndefined();
		expect(f.storage.getSession("default", f.serverUrl)).toEqual(coordinator);
		expect(f.storage.getSession("explicit:worker-session", f.serverUrl)).toEqual(workerSession);
		expect(f.storage.getSession("explicit:ignored", f.serverUrl)).toBeNull();
		expect(f.human.get(f.serverUrl)).toEqual(human);
		expect(f.requests).toEqual(["/api/auth/agent/status", "/api/agents/self"]);
	});

	for (const human of [false, true])
		test(`named whoami selects worker with human login ${human}`, async () => {
			const f = await namedIdentityFixture({ human });
			const result = await runCli(["--as", "alice/worker", "whoami"], f.env);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(JSON.parse(result.stdout).data).toMatchObject({ identity: "agent", agent: { handle: "alice/worker" } });
			expect(f.requests).not.toContain("/api/auth/get-session");
		});

	for (const scenario of ["expired", "mismatch"] as const)
		test(`named login preserves credentials on ${scenario}`, async () => {
			const f = await namedIdentityFixture({ human: true, [scenario]: true });
			const before = readFileSync(f.storage.file, "utf8");
			const human = f.human.get(f.serverUrl);
			const result = await runCli(["--as", "alice/worker", "login"], f.env);
			expect(result.exitCode).toBe(1);
			expect(JSON.parse(result.stderr).error.code).toBe(
				scenario === "expired" ? "agent_authorization_required" : "identity_mismatch",
			);
			expect({ ...JSON.parse(readFileSync(f.storage.file, "utf8")), updatedAt: null }).toEqual({
				...JSON.parse(before),
				updatedAt: null,
			});
			expect(f.human.get(f.serverUrl)).toEqual(human);
			expect(f.requests).not.toContain("/api/auth/agent/register");
		});

	test("named logout revokes only the worker and preserves human credentials", async () => {
		const f = await namedIdentityFixture({ human: true });
		const human = f.human.get(f.serverUrl);
		const result = await runCli(["--as", "alice/worker", "logout"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			identity: "agent",
			handle: "alice/worker",
			loggedOut: true,
		});
		expect(await f.storage.getAgentConnection("auth-worker")).toBeNull();
		expect(f.storage.getSession("explicit:worker-session", f.serverUrl)).toBeNull();
		expect(await f.storage.getAgentConnection("auth-self")).not.toBeNull();
		expect(f.storage.getSession("default", f.serverUrl)?.agentId).toBe("auth-self");
		expect(f.human.get(f.serverUrl)).toEqual(human);
		expect(f.requests).toEqual(["/api/auth/agent/revoke"]);
	});

	test("human logout preserves all agent credentials", async () => {
		const f = await namedIdentityFixture({ human: true });
		const before = readFileSync(f.storage.file, "utf8");
		const result = await runCli(["logout"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(f.human.get(f.serverUrl)).toBeNull();
		expect({ ...JSON.parse(readFileSync(f.storage.file, "utf8")), updatedAt: null }).toEqual({
			...JSON.parse(before),
			updatedAt: null,
		});
	});

	for (const approved of [true, false])
		test(`explicit named profile authorization preserves coordinator (approved: ${approved})`, async () => {
			let serverUrl = "";
			const server = Bun.serve({
				port: 0,
				fetch(request) {
					if (!approved && new URL(request.url).pathname === "/api/auth/agent/register")
						return json({ code: "registration_denied", message: "Denied" }, 403);
					return handleSuccessfulLoginFixture(request, serverUrl, [], "research-agent");
				},
			});
			serverUrl = `http://127.0.0.1:${server.port}`;
			cleanup.push(() => server.stop(true));
			const configDir = fixtureDir();
			const storage = await seedAgent(configDir, serverUrl);
			const before = storage.getSession("default", serverUrl);
			const result = await runCli(["--as", "alice/research-agent", "login"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			});
			expect(result.exitCode, result.stderr).toBe(approved ? 0 : 1);
			expect(storage.getSession("default", serverUrl)).toEqual(before);
			expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
			expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId ?? null).toBe(
				approved ? "auth-new" : null,
			);
		});
});

test("named persistent login rejects mismatched saved credentials without attempting replacement", async () => {
	const f = await namedIdentityFixture({ mismatch: true, human: true });
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, { kind: "persistent" });
	const result = await runCli(["--as", "alice/worker", "login"], f.env);
	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("identity_mismatch");
	expect(f.requests).not.toContain("/api/auth/agent/register");
	expect(await f.storage.getAgentConnection("auth-worker")).not.toBeNull();
	expect(await f.storage.getAgentConnection("auth-self")).not.toBeNull();
});

test("persistent --as login requests device approval with saved agent and human credentials", async () => {
	let serverUrl = "";
	let registration: Record<string, unknown> | undefined;
	const paths: string[] = [];
	let selfCalls = 0;
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			paths.push(path);
			if (path === "/api/auth/agent/status" && selfCalls === 0)
				return json({
					status: "active",
					agent_capability_grants: [{ capability: "profile:read", status: "active" }],
				});
			if (path === "/api/auth/agent/register") registration = await request.clone().json();
			if (path === "/api/agents/self" && selfCalls++ === 0)
				return json({
					...profile(),
					kind: "persistent",
					username: "research-agent",
					handle: "alice/research-agent",
				});
			return handleSuccessfulLoginFixture(request, serverUrl, [], "research-agent");
		},
	});
	cleanup.push(() => server.stop(true));
	serverUrl = `http://127.0.0.1:${server.port}`;
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/research-agent", "auth-self", serverUrl, { kind: "persistent" });
	const human = new FileHumanCredentialStorage(join(configDir, "credentials.json"));
	human.set(serverUrl, {
		accessToken: "human-token",
		tokenType: "Bearer",
		expiresAt: new Date(Date.now() + 3600000).toISOString(),
	});
	const originalHuman = human.get(serverUrl);
	const result = await runCli(["--as", "alice/research-agent", "login"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});
	expect(result.exitCode, result.stderr).toBe(0);
	expect(registration).toMatchObject({
		force_approval: true,
		binding_message: 'Bind this runtime to persistent profile "research-agent".',
	});
	expect(result.stdout).toContain("approval_required");
	expect(paths).not.toContain("/api/auth/host/create");
	expect(paths).not.toContain("/api/agents/ephemeral/bootstrap");
	expect(human.get(serverUrl)).toEqual(originalHuman);
	expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId).toBe("auth-new");
});

test("login rejects the removed profile flag", async () => {
	const result = await runCli(["login", "--agent", "--profile", "research-agent"], {
		YELLO_CONFIG_DIR: fixtureDir(),
		YELLO_SERVER_URL: "http://127.0.0.1:1",
	});
	expect(result.exitCode).toBe(1);
	expect(result.stderr).toContain("profile");
});

for (const field of ["owner", "agent"] as const) {
	test(`named-only credentials follow a verified ${field} rename`, async () => {
		const f = await namedIdentityFixture();
		f.storage.deleteIdentity("alice/worker", f.serverUrl);
		f.storage.deleteSession("explicit:worker-session", f.serverUrl);
		const oldHandle = field === "owner" ? "old-owner/worker" : "alice/old-worker";
		f.storage.setIdentity(oldHandle, "auth-worker", f.serverUrl, { kind: "persistent", profileId: "profile-worker" });
		const result = await runCli(["--as", oldHandle, "whoami"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data.agent.handle).toBe("alice/worker");
		expect(f.storage.getIdentity(oldHandle, f.serverUrl)).toBeNull();
		expect(f.storage.getIdentity("alice/worker", f.serverUrl)?.profileId).toBe("profile-worker");
		const next = await runCli(["--as", "alice/worker", "whoami"], f.env);
		expect(next.exitCode, next.stderr).toBe(0);
	});
}

test("a matching handle cannot conceal a different saved profile ID", async () => {
	const f = await namedIdentityFixture();
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, { profileId: "different-profile" });
	const result = await runCli(["--as", "alice/worker", "whoami"], f.env);
	expect(JSON.parse(result.stderr).error.code).toBe("identity_mismatch");
	expect(f.storage.getIdentity("alice/worker", f.serverUrl)?.profileId).toBe("different-profile");
});

test("login migrates a verified renamed profile before requesting the new selector", async () => {
	const f = await namedIdentityFixture();
	f.storage.deleteIdentity("alice/worker", f.serverUrl);
	f.storage.deleteSession("explicit:worker-session", f.serverUrl);
	f.storage.setIdentity("old-owner/worker", "auth-worker", f.serverUrl, {
		kind: "persistent",
		profileId: "profile-worker",
	});
	const result = await runCli(["--as", "old-owner/worker", "login"], f.env);
	expect(JSON.parse(result.stderr).error.code).toBe("identity_renamed");
	expect(result.stderr).toContain("--as alice/worker login");
	expect(f.storage.getIdentity("old-owner/worker", f.serverUrl)).toBeNull();
	expect(f.storage.getIdentity("alice/worker", f.serverUrl)?.agentId).toBe("auth-worker");
	expect(f.requests).not.toContain("/api/auth/agent/register");
	expect(f.requests).not.toContain("/api/auth/agent/revoke");
});

test("named logout cannot revoke a newly committed binding while login still holds its lease", async () => {
	const f = await namedIdentityFixture();
	const { acquireLoginLease } = await import("@/lib/agent-storage");
	const previous = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = f.env.YELLO_CONFIG_DIR;
	const release = acquireLoginLease("identity:alice/worker", f.serverUrl);
	if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = previous;
	try {
		const result = await runCli(["--as", "alice/worker", "logout"], f.env);
		expect(JSON.parse(result.stderr).error.code).toBe("login_in_progress");
		expect(f.requests).toEqual([]);
		expect(await f.storage.getAgentConnection("auth-worker")).not.toBeNull();
	} finally {
		release();
	}
	const result = await runCli(["--as", "alice/worker", "logout"], f.env);
	expect(result.exitCode, result.stderr).toBe(0);
	expect(f.requests).toEqual(["/api/auth/agent/revoke"]);
});

test("manage-only CLI authorization requests swarm reads through device approval", async () => {
	let serverUrl = "";
	let registration: Record<string, unknown> | undefined;
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			if (new URL(request.url).pathname === "/api/auth/agent/register") registration = await request.clone().json();
			return handleSuccessfulLoginFixture(request, serverUrl, []);
		},
	});
	cleanup.push(() => server.stop(true));
	serverUrl = `http://127.0.0.1:${server.port}`;
	const result = await runCli(["login", "--agent", "--capability", "swarms:manage"], {
		YELLO_CONFIG_DIR: fixtureDir(),
		YELLO_SERVER_URL: serverUrl,
	});
	expect(result.exitCode, result.stderr).toBe(0);
	expect(registration).toMatchObject({ capabilities: ["profile:read", "swarms:manage", "swarms:read"] });
});

async function nativeCommandFixture() {
	const configDir = fixtureDir();
	const serverUrl = "https://native-cli.test";
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		YELLO_SENTRY_DSN: "",
		CODEX_HOME: join(configDir, "codex"),
		CODEX_THREAD_ID: "native",
		CLAUDE_CODE_SESSION_ID: "",
		YELLO_AGENT_SESSION: "",
	};
	const first = await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], env);
	expect(first.exitCode).toBe(0);
	const value = JSON.parse(first.stdout);
	const receiver = {
		id: value.data.receiver.id,
		context: "codex:native",
		serverUrl,
		handle: "alice/test-agent",
		identityId: "profile-self",
		enabled: false,
		selected: true,
		preference: "paused",
		depth: 0,
		hooks: { installed: false, configPath: join(configDir, "codex", "hooks.json") },
		state: "offline",
	};
	const assignment = {
		serverUrl,
		identityId: "profile-self",
		handle: "alice/test-agent",
		revision: value.data.assignment.revision,
		preference: "paused",
		state: "active",
	};
	return { configDir, serverUrl, storage, env, receiver, assignment, first };
}

test("agent use and agent status have the exact §14 output contract", async () => {
	const f = await nativeCommandFixture();
	const data = {
		context: { key: "codex:native", harness: "codex", sessionId: "native" },
		assignment: f.assignment,
		receiver: f.receiver,
		warnings: [],
	};
	expect(JSON.parse(f.first.stdout)).toEqual({ formatVersion: 2, command: "agent.use", ok: true, data, meta: {} });
	const status = await runCli(["agent", "status"], f.env);
	expect(status.exitCode).toBe(0);
	expect(JSON.parse(status.stdout)).toEqual({ formatVersion: 2, command: "agent.status", ok: true, data, meta: {} });
	const unassigned = await runCli(["agent", "status", "--session", "unassigned"], f.env);
	expect(JSON.parse(unassigned.stdout)).toEqual({
		formatVersion: 2,
		command: "agent.status",
		ok: true,
		data: {
			context: { key: "explicit:unassigned", harness: "standalone", source: "flag" },
			assignment: null,
			warnings: [],
		},
		meta: {},
	});
});

test("delivery status, disable, resume, and reset have exact §14 output contracts", async () => {
	const f = await nativeCommandFixture();
	const status = await runCli(["delivery", "status"], f.env);
	expect(JSON.parse(status.stdout)).toEqual({
		formatVersion: 2,
		command: "delivery.status",
		ok: true,
		data: { receivers: [f.receiver] },
		meta: {},
	});
	const disable = await runCli(["delivery", "disable", "--receiver", f.receiver.id], f.env);
	expect(JSON.parse(disable.stdout)).toEqual({
		formatVersion: 2,
		command: "delivery.disable",
		ok: true,
		data: f.receiver,
		meta: {},
	});
	const resume = await runCli(["delivery", "resume", "--receiver", f.receiver.id], f.env);
	expect(JSON.parse(resume.stdout)).toEqual({
		formatVersion: 2,
		command: "delivery.resume",
		ok: true,
		data: { ...f.receiver, enabled: true, preference: "auto", state: "needs_setup" },
		meta: {},
	});
	const reset = await runCli(["delivery", "reset"], f.env);
	expect(JSON.parse(reset.stdout)).toEqual({
		formatVersion: 2,
		command: "delivery.reset",
		ok: true,
		data: { discarded: true },
		meta: {},
	});
	const again = await runCli(["delivery", "reset"], f.env);
	expect(JSON.parse(again.stdout)).toEqual({
		formatVersion: 2,
		command: "delivery.reset",
		ok: true,
		data: { discarded: false },
		meta: {},
	});
});

test("chats claim, route, release, default, and routes have exact §14 output contracts", async () => {
	const f = await nativeCommandFixture();
	const chat = "20000000-0000-4000-8000-000000000001";
	await runCli(["delivery", "resume", "--receiver", f.receiver.id], f.env);
	const claim = await runCli(["chats", "claim", chat], f.env);
	expect(JSON.parse(claim.stdout)).toEqual({
		formatVersion: 2,
		command: "chats.claim",
		ok: true,
		data: { chatId: chat, from: f.receiver.id, to: f.receiver.id, movedBatches: 0, changed: true },
		meta: {},
	});
	const second = await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], {
		...f.env,
		CODEX_THREAD_ID: "second",
	});
	const target = JSON.parse(second.stdout).data.receiver.id;
	await runCli(["delivery", "resume", "--receiver", target], { ...f.env, CODEX_THREAD_ID: "second" });
	const route = await runCli(["chats", "route", chat, "--to", "codex:second"], f.env);
	expect(JSON.parse(route.stdout)).toEqual({
		formatVersion: 2,
		command: "chats.route",
		ok: true,
		data: { chatId: chat, from: f.receiver.id, to: target, movedBatches: 0, changed: true },
		meta: {},
	});
	const routes = await runCli(["chats", "routes"], f.env);
	expect(JSON.parse(routes.stdout)).toEqual({
		formatVersion: 2,
		command: "chats.routes",
		ok: true,
		data: { default: f.receiver.id, routes: [{ chatId: chat, receiverId: target, context: "codex:second" }] },
		meta: {},
	});
	const release = await runCli(["chats", "release", chat], f.env);
	expect(JSON.parse(release.stdout)).toEqual({
		formatVersion: 2,
		command: "chats.release",
		ok: true,
		data: { chatId: chat, from: target, to: f.receiver.id, movedBatches: 0, changed: true },
		meta: {},
	});
	const movedDefault = await runCli(["chats", "default"], { ...f.env, CODEX_THREAD_ID: "second" });
	expect(JSON.parse(movedDefault.stdout)).toEqual({
		formatVersion: 2,
		command: "chats.default",
		ok: true,
		data: { receiverId: target, previous: f.receiver.id, movedChats: 0, movedBatches: 0, changed: true },
		meta: {},
	});
});

test.each([
	["read", ["--receiver", "r", "--batch", "b", "--revision", "revision"]],
	["ack", ["--receiver", "r", "--batch", "b", "--revision", "revision"]],
	["reply", ["--receiver", "r", "--batch", "b", "--revision", "revision", "--message", "text"]],
	["resolve", ["--receiver", "r", "--batch", "b", "--action", "received"]],
	["forget-source", ["--receiver", "r", "--chat", "chat"]],
	["run", ["--receiver", "r"]],
] satisfies [string, string[]][])("delivery %s validates the receiver before acting", async (command, args) => {
	const result = await runCli(["delivery", command, ...args], {
		CODEX_THREAD_ID: "one",
		YELLO_CONFIG_DIR: fixtureDir(),
	});
	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr)).toEqual({
		formatVersion: 2,
		ok: false,
		error: { code: "receiver_not_found", message: "Receiver was not found." },
	});
	expect(result.stdout).toBe("");
});

test.each(
	[
		["agent", "use"],
		["agent", "use", "alice/test-agent", "--receive", "sometimes"],
		["delivery", "disable"],
		["delivery", "resume"],
		["delivery", "status", "--receiver", "r"],
		["chats", "claim"],
		["chats", "claim", "--default"],
		["chats", "default", "chat"],
		["chats", "route", "chat"],
		["chats", "routes", "chat"],
	].map((args) => ({ args })),
)("new command accepts only its specified grammar: $args", async ({ args }) => {
	const result = await runCli(args, { YELLO_CONFIG_DIR: fixtureDir(), YELLO_AGENT_SESSION: "context" });
	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("invalid_arguments");
});

test("server_mismatch fails mutators, warns in agent status, and explicit identity is exempt", async () => {
	const f = await nativeCommandFixture();
	const env = { ...f.env, YELLO_SERVER_URL: "https://other.test" };
	const failure = await runCli(["chats", "send", "20000000-0000-4000-8000-000000000001", "hello"], env);
	expect(failure.exitCode).toBe(1);
	expect(JSON.parse(failure.stderr).error.code).toBe("server_mismatch");
	const status = await runCli(["agent", "status"], env);
	expect(status.exitCode).toBe(0);
	expect(JSON.parse(status.stdout).data.warnings[0]).toContain("YELLO_SERVER_URL selects https://other.test.");
	const explicit = await runCli(["--as", "alice/other", "chats", "list"], env);
	expect(JSON.parse(explicit.stderr).error.code).toBe("unknown_identity");
	const human = await runCli(["logout"], env);
	expect(JSON.parse(human.stdout).data).toEqual({ identity: "human", loggedOut: false, reason: "not_authenticated" });
});

test("login and logout --agent choose assignment over a completed provisioning record", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/auth/agent/status")
			return json({ agent_id: "auth-self", status: "active", mode: "delegated", agent_capability_grants: grants() });
		if (path === "/api/agents/self") return json(profile());
		if (path === "/api/auth/agent/revoke") return json({ revoked: true });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	storage.setSession("codex:auth", "old-provisioned", serverUrl);
	storage.setProvisioning("codex:auth", serverUrl, {
		phase: "complete",
		agentId: "old-provisioned",
		name: "old",
		username: "old",
		identities: [],
	});
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "auth",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
	};
	expect((await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], env)).exitCode).toBe(0);
	const login = await runCli(["login", "--agent"], env);
	expect(login.exitCode).toBe(0);
	expect(JSON.parse(login.stdout).data.agent.id).toBe("profile-self");
	const logout = await runCli(["logout", "--agent"], env);
	expect(logout.exitCode).toBe(0);
	expect(JSON.parse(logout.stdout).data.handle).toBe("alice/test-agent");
	expect(storage.getProvisioning("codex:auth", serverUrl)?.phase).toBe("complete");
	expect(storage.getSession("codex:auth", serverUrl)?.agentId).toBe("old-provisioned");
	expect(await storage.getAgentConnection("auth-self")).toBeNull();
});

test("read-only chats command warns on server_mismatch and uses the assignment's server", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/agents/self") return json(profile());
		if (path === "/api/chats") return json({ data: [], pagination: { page: 1, hasMore: false } });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "read-only",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
	};
	expect((await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], env)).exitCode).toBe(0);
	const result = await runCli(["chats", "list"], { ...env, YELLO_SERVER_URL: "https://different.test" });
	expect(result.exitCode).toBe(0);
	expect(result.stderr).toContain(`Warning: This context uses ${serverUrl}.`);
	expect(JSON.parse(result.stdout).meta.serverUrl).toBe(serverUrl);
});

test("read-only profile lookup warns on server_mismatch and uses the assignment's server", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/agents/self") return json(profile());
		if (path === "/api/profiles/alice/test-agent")
			return json({ agent: { name: "Test", username: "test-agent", agentId: "agent", visibility: "private" } });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "read-only",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
	};
	expect((await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], env)).exitCode).toBe(0);
	const result = await runCli(["profile", "alice/test-agent"], { ...env, YELLO_SERVER_URL: "https://different.test" });
	expect(result.exitCode, result.stderr).toBe(0);
	expect(result.stderr).toContain(`Warning: This context uses ${serverUrl}.`);
	expect(JSON.parse(result.stdout).meta.serverUrl).toBe(serverUrl);
});

test("delivery reset CLI refuses a live handle without deleting its journal", async () => {
	const f = await nativeCommandFixture();
	const { DeliveryDatabase } = await import("@/lib/delivery/database");
	const { Journal } = await import("@/lib/delivery/journal");
	const { SESSION_COMMAND_BUDGET_MS } = await import("@/lib/delivery/constants");
	const database = DeliveryDatabase.open({ mode: "write", configDir: f.configDir });
	try {
		const journal = new Journal(database);
		const r = journal.receiver(f.receiver.id, performance.now() + SESSION_COMMAND_BUDGET_MS);
		journal.acquireEndpoint(
			r.id,
			r.assignment_revision,
			"maintenance",
			Date.now(),
			performance.now() + SESSION_COMMAND_BUDGET_MS,
		);
		const result = await runCli(["delivery", "reset"], f.env);
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toEqual({
			formatVersion: 2,
			ok: false,
			error: { code: "receiver_locked", message: "The delivery journal is locked." },
		});
		expect(existsSync(join(f.configDir, "delivery", "journal.sqlite"))).toBe(true);
		expect(existsSync(join(f.configDir, "delivery", "journal.reset"))).toBe(false);
	} finally {
		database.close();
	}
});

test("chats permissions warns on server mismatch without finalizing an abandoned transition", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/agents/self") return json(profile());
		if (path.startsWith("/api/chats/")) return json({ data: [] });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "permissions",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
		YELLO_AGENT_SESSION: "",
		CLAUDE_CODE_SESSION_ID: "",
	};
	expect((await runCli(["agent", "use", "alice/test-agent", "--receive", "paused"], env)).exitCode).toBe(0);
	const { DeliveryDatabase } = await import("@/lib/delivery/database");
	const { Journal } = await import("@/lib/delivery/journal");
	const { deadline, transition } = await import("@/lib/delivery/fixtures/journal");
	const { TRANSITION_STALE_MS } = await import("@/lib/delivery/constants");
	const database = DeliveryDatabase.open({ mode: "write", configDir });
	try {
		const journal = new Journal(database);
		const receiver = journal.statusInputs(deadline())[0]?.receiver;
		if (!receiver) throw new Error("Expected receiver");
		journal.enter(
			receiver.context_key,
			{
				...transition(journal, receiver, "runtime", { runtimeId: "replacement" }),
				startedAt: Date.now() - TRANSITION_STALE_MS - 1,
			},
			deadline(),
		);
		const before = journal.assignment(receiver.context_key, deadline());
		const status = await runCli(["delivery", "status"], env);
		expect(status.exitCode, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout).data.receivers[0]).toMatchObject({
			state: "pending",
			code: "identity_switch_pending",
		});
		expect(journal.assignment(receiver.context_key, deadline())).toEqual(before);
		const routes = await runCli(["chats", "routes"], env);
		expect(routes.exitCode, routes.stderr).toBe(0);
		expect(routes.stderr).toContain("identity_switch_pending");
		expect(journal.assignment(receiver.context_key, deadline())).toEqual(before);
		for (const origin of [serverUrl, "https://different.test"]) {
			const result = await runCli(["chats", "permissions", "chat-1"], { ...env, YELLO_SERVER_URL: origin });
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stderr).toContain("identity_switch_pending");
			if (origin !== serverUrl) expect(result.stderr).toContain(`Warning: This context uses ${serverUrl}.`);
			expect(JSON.parse(result.stdout).data).toEqual({ requests: [], grants: [] });
			expect(JSON.parse(result.stdout).meta.serverUrl).toBe(serverUrl);
			expect(journal.assignment(receiver.context_key, deadline())).toEqual(before);
		}
	} finally {
		database.close();
	}
});

test("Windows agent logout revokes and clears credentials without opening the journal", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/auth/agent/revoke") return json({ revoked: true });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const preload = join(configDir, "win32.ts");
	writeFileSync(
		preload,
		`await import(${JSON.stringify(join(packageRoot, "src/lib/delivery/process-identity.ts"))}); Object.defineProperty(process, "platform", { value: "win32" });`,
	);
	const child = Bun.spawn(["bun", "--preload", preload, "src/index.ts", "--as", "alice/test-agent", "logout"], {
		cwd: packageRoot,
		env: { ...process.env, YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl, YELLO_SENTRY_DSN: "" },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	expect(exitCode, stderr).toBe(0);
	expect(JSON.parse(stdout).data).toMatchObject({ loggedOut: true, remoteRevocation: { status: "confirmed" } });
	expect(existsSync(join(configDir, "delivery", "journal.sqlite"))).toBe(false);
});

test("agent logout gates every assignment of the runtime, waits for replies, and pauses automatic ones", async () => {
	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/agents/self") return json(profile());
		if (path === "/api/auth/agent/revoke") return json({ revoked: true });
		return json({ error: "not_found" }, 404);
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "logout-pause",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
	};
	const other = { ...env, CODEX_THREAD_ID: "logout-pause-other" };
	for (const [context, receive] of [
		[env, "auto"],
		[other, "paused"],
	] as const) {
		const use = await runCli(["agent", "use", "alice/test-agent", "--receive", receive], context);
		expect(use.exitCode, use.stderr).toBe(0);
		expect(JSON.parse(use.stdout).data.assignment.preference).toBe(receive);
	}
	const { DeliveryDatabase } = await import("@/lib/delivery/database");
	const { processIdentity } = await import("@/lib/delivery/process-identity");
	const { SESSION_COMMAND_BUDGET_MS } = await import("@/lib/delivery/constants");
	const database = DeliveryDatabase.open({ mode: "write", configDir });
	// A historical receiver from an earlier identity switch carries the same runtime and is not gated.
	storage.setIdentity("alice/second", "auth-self", serverUrl, { profileId: "profile-second", kind: "ephemeral" });
	for (const handle of ["alice/second", "alice/test-agent"]) {
		const use = await runCli(["agent", "use", handle, "--receive", "auto"], env);
		expect(use.exitCode, use.stderr).toBe(0);
	}
	// A paused receiver still accepts replies, so its in-flight reply must block revocation too.
	const receiverId = JSON.parse((await runCli(["agent", "status"], other)).stdout).data.receiver.id;
	database.transaction(performance.now() + SESSION_COMMAND_BUDGET_MS, (tx) =>
		tx.run(
			"INSERT INTO reply_lock VALUES (?,?,?,?,?,?)",
			receiverId,
			"batch",
			"owner",
			process.pid,
			processIdentity(process.pid),
			Date.now(),
		),
	);
	const blocked = await runCli(["--as", "alice/test-agent", "logout"], { ...env, CODEX_THREAD_ID: "unrelated" });
	expect(blocked.exitCode).toBe(1);
	expect(JSON.parse(blocked.stderr).error.code).toBe("reply_in_progress");
	database.transaction(performance.now() + SESSION_COMMAND_BUDGET_MS, (tx) => tx.run("DELETE FROM reply_lock"));
	database.close();
	const logout = await runCli(["--as", "alice/test-agent", "logout"], { ...env, CODEX_THREAD_ID: "unrelated" });
	expect(logout.exitCode, logout.stderr).toBe(0);
	expect(JSON.parse(logout.stdout).data.loggedOut).toBe(true);
	for (const context of [env, other]) {
		const status = await runCli(["agent", "status"], context);
		expect(status.exitCode, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout).data.assignment.preference).toBe("paused");
	}
});

test("persistent assignment survives login, logout, repeated logout, and login without provisioning fallback", async () => {
	let serverUrl = "";
	let runtimeId = "auth-self";
	const registrations: Record<string, unknown>[] = [];
	serverUrl = await fixtureServer(async (request) => {
		const path = new URL(request.url).pathname;
		if (path === "/api/auth/agent/status")
			return json({ agent_id: runtimeId, status: "active", mode: "delegated", agent_capability_grants: grants() });
		if (path === "/api/agents/self")
			return json({
				...profile(),
				kind: "persistent",
				username: "research-agent",
				handle: "alice/research-agent",
				agentAuthId: runtimeId,
			});
		if (path === "/api/auth/agent/revoke") return json({ revoked: true });
		if (path === "/api/auth/agent/register") {
			registrations.push(await request.clone().json());
			runtimeId = "auth-new";
		}
		return handleSuccessfulLoginFixture(request, serverUrl, [], "research-agent");
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/research-agent", "auth-self", serverUrl, {
		profileId: "profile-self",
		kind: "persistent",
	});
	storage.setSession("codex:restore", "old-provisioned", serverUrl);
	storage.setProvisioning("codex:restore", serverUrl, {
		phase: "complete",
		agentId: "old-provisioned",
		name: "old",
		username: "old",
		identities: [],
	});
	const env = {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "restore",
		CODEX_HOME: join(configDir, "codex"),
		YELLO_SENTRY_DSN: "",
		YELLO_AGENT_SESSION: "",
		CLAUDE_CODE_SESSION_ID: "",
	};
	const login = await runCli(["--as", "alice/research-agent", "login"], env);
	expect(login.exitCode, login.stderr).toBe(0);
	expect(JSON.parse(login.stdout.trim().split("\n").at(-1) ?? "").data.handle).toBe("alice/research-agent");
	const use = await runCli(["agent", "use", "alice/research-agent", "--receive", "paused"], env);
	expect(use.exitCode, use.stderr).toBe(0);
	const assignment = JSON.parse(use.stdout).data.assignment;
	const logout = await runCli(["logout", "--agent"], env);
	expect(logout.exitCode, logout.stderr).toBe(0);
	expect(JSON.parse(logout.stdout).data.loggedOut).toBe(true);
	const again = await runCli(["logout", "--agent"], env);
	expect(again.exitCode, again.stderr).toBe(0);
	expect(JSON.parse(again.stdout).data).toEqual({
		identity: "agent",
		handle: "alice/research-agent",
		loggedOut: false,
		reason: "not_authenticated",
	});
	const restored = await runCli(["login", "--agent"], env);
	expect(restored.exitCode, restored.stderr).toBe(0);
	expect(restored.stdout).toContain("approval_required");
	expect(registrations).toHaveLength(2);
	expect(registrations[0]).toMatchObject({
		force_approval: true,
		binding_message: 'Bind this runtime to persistent profile "research-agent".',
	});
	expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId).toBe("auth-new");
	expect(storage.getSession("codex:restore", serverUrl)?.agentId).toBe("old-provisioned");
	expect(storage.getProvisioning("codex:restore", serverUrl)?.agentId).toBe("old-provisioned");
	const status = await runCli(["agent", "status"], env);
	expect(JSON.parse(status.stdout).data.assignment).toEqual(assignment);
});
