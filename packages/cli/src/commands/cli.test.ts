import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentConnection, type CapabilityGrant, generateKeypair, type ProviderConfig } from "@auth/agent";
import { createPiiReport } from "@yellobook/privacy/detect";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { FileAgentStorage } from "@/lib/agent-storage";
import { DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { currentCliCommand } from "@/lib/current-cli";
import { DeliveryCoordinator } from "@/lib/delivery/coordinator";
import { ipcHandler } from "@/lib/delivery/runner";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";

const packageRoot = join(import.meta.dir, "..", "..");

const cliInvocation = currentCliCommand(process.execPath, join(packageRoot, "src/index.ts"));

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

async function seedAgent(configDir: string, serverUrl: string, agentId = "auth-self", provisioned = true) {
	const storage = new FileAgentStorage(join(configDir, "state.json"));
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
	storage.setIdentity("alice/test-agent", agentId, serverUrl, { profileId: "profile-self", kind: "ephemeral" });
	storage.setSession("explicit:test-session", agentId, serverUrl);

	if (provisioned)
		storage.setProvisioning("explicit:test-session", serverUrl, {
			name: "Test",
			username: "test-agent",
			phase: "complete",
			agentId,
			identities: [],
		});

	return storage;
}

async function runCli(args: string[], env: Record<string, string> = {}, preload?: string) {
	const proc = Bun.spawn(["bun", ...(preload ? ["--preload", preload] : []), "src/index.ts", ...args], {
		cwd: packageRoot,
		env: {
			...process.env,
			AI_AGENT: "test",
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID ? "" : "test-session",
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
	test.each([false, true])(
		"prints the fetched guide without login or an output wrapper (redirect: %s)",
		async (redirect) => {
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
		},
	);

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
				kind: "persistent",
				username: profileUsername,
				handle: `alice/${profileUsername}`,
				agentAuthId: "auth-new",
			});
		default:
			return json({ error: "not found" }, 404);
	}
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

// oxlint-disable-next-line complexity/complexity -- This suite callback registers independent tests; each test is checked separately.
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
		expect(loginHelp.stdout).not.toContain("--agent");
		expect(loginHelp.stdout).toContain("--headless");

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

		const humanStorage = new FileHumanCredentialStorage(join(configDir, "state.json"));
		expect(humanStorage.get(serverUrl)?.accessToken).toBe("human-token-rotated");
		expect(agentStorage.getSession("explicit:test-session", serverUrl)?.agentId).toBe("auth-self");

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
		expect(agentStorage.getSession("explicit:test-session", serverUrl)?.agentId).toBe("auth-self");
	});

	test("whoami --agent selects the saved agent identity", async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(["agent", "whoami"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "agent.whoami",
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
			sourceAgentId: "profile-self",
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
			command: "agent.update",
			data: { name: "Investigator", description: "Checking checkout logs" },
		});
	});

	test("send requires the authenticated in-memory coordinator", async () => {
		const serverUrl = await fixtureServer(() => json(profile()));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(["chats", "send", "chat-1", "hello"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
			YELLO_DELIVERY_SOCKET: "",
			YELLO_DELIVERY_TOKEN: "",
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("native_context_required");
	});
	test("send rejects an unknown explicit identity before contacting the coordinator", async () => {
		const result = await runCli(["--as", "alice/missing", "chats", "send", "chat-1", "hello"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_DELIVERY_SOCKET: "/tmp/nonexistent-yello-test.sock",
			YELLO_DELIVERY_TOKEN: "test-token",
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("unknown_identity");
	});
	test("history reads use opaque cursors without ACKs or local delivery writes", async () => {
		const paths: string[] = [];

		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);
			paths.push(url.pathname + url.search);

			if (url.pathname === "/api/agents/self") return json(profile());

			if (url.pathname.endsWith("/messages"))
				return json({ version: 2, data: [], cursor: "snapshot", liveCursor: "live", hasMore: false, receipts: [] });

			return json({ error: "not found" }, 404);
		});

		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(["chats", "read", "chat-1", "--cursor", "resume"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(paths).toContain("/api/chats/chat-1/messages?cursor=resume&limit=100");
		expect(paths.some((path) => path.endsWith("/cursor"))).toBe(false);
	});
	test("restart requires review of the current owner before a fence transition", async () => {
		let transitions = 0;

		const serverUrl = await fixtureServer((request) => {
			const url = new URL(request.url);

			if (url.pathname === "/api/agents/self") return json(profile());

			if (url.pathname.endsWith("/delivery"))
				return json({ owner: { ownerId: "existing-owner" }, tail: "5", recent: [] });

			if (url.pathname.endsWith("/owner")) transitions++;

			return json({ error: "not found" }, 404);
		});

		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);

		const result = await runCli(["delivery", "run", "--chat", "chat-1", "--via", "codex", "--context", "thread"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("startup_review_required");
		expect(transitions).toBe(0);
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

		const result = await runCli(["agent", "login", "alice/test-agent"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(profileCalls).toBe(2);
		expect(JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
			command: "agent.login",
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

		const result = await runCli(["agent", "login", " Alice/Research-Agent "], {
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
			binding_message: `Bind this runtime to persistent profile "alice/${profile}".`,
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

		const result = await runCli(["agent", "login", "alice/research-agent"], {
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

		const result = await runCli(["agent", "login", "alice/research-agent"], {
			YELLO_CONFIG_DIR: fixtureDir(),
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_approval_url" } });
		expect(result.stdout).not.toContain("profile=research-agent");
	});

	test("profile-targeted login rejects the shared username contract before connecting", async () => {
		const invalid = await runCli(["agent", "login", "alice/-not-valid"], {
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

		const result = await runCli(["agent", "login", "alice/research-agent"], {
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
		new FileHumanCredentialStorage(join(configDir, "state.json")).set(serverUrl, {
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
			new FileAgentStorage(join(configDir, "state.json")).getSession(`explicit:${session}`, serverUrl)?.agentId,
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

		const assigned = await runCli(["agent", "whoami"], {
			YELLO_AGENT_SESSION: session,
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(assigned.exitCode, assigned.stderr).toBe(0);
		expect(JSON.parse(assigned.stdout)).toMatchObject({
			data: { agent: { handle: "alice/cli-worker" } },
		});

		const status = await runCli(["agent", "status", "--session", session], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(status.exitCode, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout).data).toMatchObject({
			state: "provisioned",
			assignment: null,
			startup: null,
			provisioning: { agentId: "00000000-0000-4000-8000-000000000003" },
		});
		expect(status.stdout).not.toContain("legacy");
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

		const result = await runCli(["agent", "login", "alice/test-agent"], {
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
		const storage = new FileAgentStorage(join(configDir, "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.getSession("explicit:test-session", serverUrl)).toBeNull();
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

			const result = await runCli(["agent", "login", "alice/test-agent"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: state.serverUrl,
			});

			expect(result.exitCode).toBe(1);
			expect(JSON.parse(result.stderr)).toMatchObject({
				error: { code: "capability_discovery_failed", details: { serverUrl: state.serverUrl } },
			});
			expect(state.capabilityCalls).toBe(scenario.expectedCapabilityCalls);
			expect(state.registerCalls).toBe(0);
			const storage = new FileAgentStorage(join(configDir, "state.json"));
			expect(await storage.getHostIdentity()).toBeNull();
			expect(await storage.listAgentConnections()).toEqual([]);
			expect(storage.getSession("explicit:test-session", state.serverUrl)).toBeNull();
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

		const result = await runCli(["agent", "login", "alice/test-agent"], {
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
		const storage = new FileAgentStorage(join(configDir, "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
		expect(await storage.listAgentConnections()).toEqual([]);
		expect(storage.getSession("explicit:test-session", serverUrl)).toBeNull();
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

		const result = await runCli(["agent", "login", "alice/test-agent", "--capability", "custom:run"], {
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
		const storage = new FileAgentStorage(join(configDir, "state.json"));
		expect(await storage.getHostIdentity()).toBeNull();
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
		const storage = await seedAgent(configDir, serverUrl, "auth-self", false);

		const result = await runCli(["agent", "logout", "alice/test-agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			loggedOut: true,
			remoteRevocation: { attempted: true, status: "failed", error: { code: "http_503", status: 503 } },
		});
		expect(revokeCalls).toBe(1);
		expect(storage.getSession("explicit:test-session", serverUrl)).toBeNull();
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
		expect(storage.getSession("explicit:test-session", serverA)?.agentId).toBe("auth-a");
		expect(storage.getSession("explicit:test-session", serverB)?.agentId).toBe("auth-b");

		const result = await runCli(["agent", "logout", "alice/test-agent"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverA,
		});

		expect(result.exitCode, result.stderr).toBe(0);
		expect(serverARevokes).toBe(1);
		expect(serverBRevokes).toBe(0);
		expect(storage.getSession("explicit:test-session", serverA)).toBeNull();
		expect(await storage.getAgentConnection("auth-a")).toBeNull();
		expect(storage.getSession("explicit:test-session", serverB)?.agentId).toBe("auth-b");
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

		const result = await runCli(["agent", "logout", "alice/test-agent"], {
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
		expect(storage.getSession("explicit:test-session", serverUrl)).toBeNull();
	});
});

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
	const human = new FileHumanCredentialStorage(join(configDir, "state.json"));

	if (options.human)
		human.set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
		});

	return { storage, human, serverUrl, requests, env: { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl } };
}

describe("identity selection contract", () => {
	for (const human of [false, true])
		test(`named whoami selects worker with human login ${human}`, async () => {
			const f = await namedIdentityFixture({ human });
			const result = await runCli(["--as", "alice/worker", "agent", "whoami"], f.env);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(JSON.parse(result.stdout).data).toMatchObject({ identity: "agent", agent: { handle: "alice/worker" } });
			expect(f.requests).not.toContain("/api/auth/get-session");
		});

	test("named logout revokes only the worker and preserves human credentials", async () => {
		const f = await namedIdentityFixture({ human: true });
		const human = f.human.get(f.serverUrl);
		const result = await runCli(["agent", "logout", "alice/worker"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data).toMatchObject({
			identity: "agent",
			handle: "alice/worker",
			loggedOut: true,
		});
		expect(await f.storage.getAgentConnection("auth-worker")).toBeNull();
		expect(f.storage.getSession("explicit:worker-session", f.serverUrl)).toBeNull();
		expect(await f.storage.getAgentConnection("auth-self")).not.toBeNull();
		expect(f.storage.getSession("explicit:test-session", f.serverUrl)?.agentId).toBe("auth-self");
		expect(f.human.get(f.serverUrl)).toEqual(human);
		expect(f.requests).toEqual(["/api/auth/agent/revoke"]);
	});

	test("human logout preserves all agent credentials", async () => {
		const f = await namedIdentityFixture({ human: true });
		const before = readFileSync(f.storage.file, "utf8");
		const result = await runCli(["logout"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(f.human.get(f.serverUrl)).toBeNull();
		expect(JSON.parse(readFileSync(f.storage.file, "utf8")).agent).toEqual(JSON.parse(before).agent);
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
			const before = storage.getSession("explicit:test-session", serverUrl);

			const result = await runCli(["agent", "login", "alice/research-agent"], {
				YELLO_CONFIG_DIR: configDir,
				YELLO_SERVER_URL: serverUrl,
			});

			expect(result.exitCode, result.stderr).toBe(approved ? 0 : 1);
			expect(storage.getSession("explicit:test-session", serverUrl)).toEqual(before);
			expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
			expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId ?? null).toBe(
				approved ? "auth-new" : null,
			);
		});
});

test("named persistent login rejects mismatched saved credentials without attempting replacement", async () => {
	const f = await namedIdentityFixture({ mismatch: true, human: true });
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, { kind: "persistent" });
	const result = await runCli(["agent", "login", "alice/worker"], f.env);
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
	const human = new FileHumanCredentialStorage(join(configDir, "state.json"));
	human.set(serverUrl, {
		accessToken: "human-token",
		tokenType: "Bearer",
		expiresAt: new Date(Date.now() + 3600000).toISOString(),
	});
	const originalHuman = human.get(serverUrl);

	const result = await runCli(["agent", "login", "alice/research-agent"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(registration).toMatchObject({
		force_approval: true,
		binding_message: 'Bind this runtime to persistent profile "alice/research-agent".',
	});
	expect(result.stdout).toContain("approval_required");
	expect(paths).not.toContain("/api/auth/host/create");
	expect(paths).not.toContain("/api/agents/ephemeral/bootstrap");
	expect(human.get(serverUrl)).toEqual(originalHuman);
	expect(storage.getIdentity("alice/research-agent", serverUrl)?.agentId).toBe("auth-new");
});

test("login rejects the removed profile flag", async () => {
	const result = await runCli(["agent", "login", "alice/test-agent", "--profile", "research-agent"], {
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
		const result = await runCli(["--as", oldHandle, "agent", "whoami"], f.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(JSON.parse(result.stdout).data.agent.handle).toBe("alice/worker");
		expect(f.storage.getIdentity(oldHandle, f.serverUrl)).toBeNull();
		expect(f.storage.getIdentity("alice/worker", f.serverUrl)?.profileId).toBe("profile-worker");
		const next = await runCli(["--as", "alice/worker", "agent", "whoami"], f.env);
		expect(next.exitCode, next.stderr).toBe(0);
	});
}

test("a matching handle cannot conceal a different saved profile ID", async () => {
	const f = await namedIdentityFixture();
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, { profileId: "different-profile" });
	const result = await runCli(["--as", "alice/worker", "agent", "whoami"], f.env);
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
	const result = await runCli(["agent", "login", "old-owner/worker"], f.env);
	expect(JSON.parse(result.stderr).error.code).toBe("identity_renamed");
	expect(result.stderr).toContain("agent login alice/worker");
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
		const result = await runCli(["agent", "logout", "alice/worker"], f.env);
		expect(JSON.parse(result.stderr).error.code).toBe("login_in_progress");
		expect(f.requests).toEqual([]);
		expect(await f.storage.getAgentConnection("auth-worker")).not.toBeNull();
	} finally {
		release();
	}

	const result = await runCli(["agent", "logout", "alice/worker"], f.env);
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

	const result = await runCli(["agent", "login", "alice/test-agent", "--capability", "swarms:manage"], {
		YELLO_CONFIG_DIR: fixtureDir(),
		YELLO_SERVER_URL: serverUrl,
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(registration).toMatchObject({ capabilities: ["profile:read", "swarms:manage", "swarms:read"] });
});

describe("session identity selection", () => {
	test("agent use persists an assignment, commands resolve it, and status stays local on origin mismatch", async () => {
		let lookups = 0;

		const serverUrl = await fixtureServer((request) => {
			if (new URL(request.url).pathname === "/api/agents/self") lookups++;

			return handleCommandFixture(request, []);
		});

		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self", kind: "ephemeral" });
		const env = { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl, CODEX_THREAD_ID: "session-one" };
		const use = await runCli(["agent", "use", "alice/test-agent"], env);
		expect(use.exitCode, use.stderr).toBe(0);
		expect(JSON.parse(use.stdout)).toMatchObject({
			command: "agent.use",
			data: { assignment: { identityId: "profile-self", runtimeId: "auth-self", serverUrl } },
		});
		const who = await runCli(["agent", "whoami"], env);
		expect(who.exitCode, who.stderr).toBe(0);
		expect(JSON.parse(who.stdout)).toMatchObject({ data: { agent: { id: "profile-self" } } });
		const before = lookups;
		const movedEnv = { ...env, YELLO_SERVER_URL: "https://unreachable.invalid" };
		const status = await runCli(["agent", "status"], movedEnv);
		expect(status.exitCode, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout)).toMatchObject({
			data: { assignment: { serverUrl }, warnings: [{ code: "server_mismatch" }] },
		});

		for (const args of [["agent", "whoami"]]) {
			const result = await runCli(args, movedEnv);
			expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "server_mismatch" } });
		}

		expect(lookups).toBe(before);
	});

	test("assignment changes during identity lookup prevent the command's API operation", async () => {
		let storage: FileAgentStorage;
		let swapped = false;
		let workflowCalls = 0;

		const serverUrl = await fixtureServer((request) => {
			const path = new URL(request.url).pathname;

			if (path === "/api/agents/self" && !swapped) {
				swapped = true;
				const assignment = storage.getAssignment("codex:session-one")!;
				storage.assignSession(
					"codex:session-one",
					assignment.revision,
					storage.getIdentity("alice/other", serverUrl)!,
				);
			}

			if (path === "/api/chats") workflowCalls++;

			return handleCommandFixture(request, []);
		});

		const configDir = fixtureDir();
		storage = await seedAgent(configDir, serverUrl);
		storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self" });
		const connection = await storage.getAgentConnection("auth-self");
		await storage.setAgentConnection("auth-other", { ...connection!, agentId: "auth-other" });
		storage.setIdentity("alice/other", "auth-other", serverUrl, { profileId: "profile-other" });
		storage.assignSession("codex:session-one", null, storage.getIdentity("alice/test-agent", serverUrl)!);

		const result = await runCli(["chats", "list"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
			CODEX_THREAD_ID: "session-one",
		});

		expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "assignment_changed" } });
		expect(workflowCalls).toBe(0);
	});
});

for (const native of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "PI_SESSION_ID"]) {
	test(`generated worker cleanup targets the worker under ${native}`, async () => {
		const { cliCommand } = await import("@/lib/current-cli");
		const f = await namedIdentityFixture();

		const command = cliCommand(["agent", "logout", "alice/worker"], "yello");

		const child = Bun.spawn(["/bin/sh", "-c", `yello() { bun src/index.ts "$@"; }; ${command}`], {
			cwd: packageRoot,
			env: { ...process.env, ...f.env, AI_AGENT: "test", [native]: "inherited-session" },
			stdout: "pipe",
			stderr: "pipe",
		});

		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);

		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout)).toMatchObject({ command: "agent.logout", data: { loggedOut: true } });
		expect(await f.storage.getAgentConnection("auth-worker")).toBeNull();
		expect(await f.storage.getAgentConnection("auth-self")).not.toBeNull();
		expect(f.requests).toEqual(["/api/auth/agent/revoke"]);
	});
}

test("assigned login retains explicit session activation metadata", async () => {
	const f = await namedIdentityFixture();
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, {
		kind: "ephemeral",
		profileId: "profile-worker",
	});
	f.storage.assignSession("explicit:worker-session", null, f.storage.getIdentity("alice/worker", f.serverUrl)!);
	const result = await runAssignedLogin({ session: "worker-session" }, f.env);
	expect(result.exitCode, result.stderr).toBe(0);
	expect(JSON.parse(result.stdout).data.session).toEqual({
		source: "flag",
		requiredEnvironment: {
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: "",
			PI_SESSION_ID: "",
			YELLO_AGENT_SESSION: "worker-session",
		},
	});
});

test("named logout keeps its explicit target when the session selection changes", async () => {
	const f = await namedIdentityFixture();

	for (const [handle, runtime, profileId] of [
		["alice/worker", "auth-worker", "profile-worker"],
		["alice/test-agent", "auth-self", "profile-self"],
	])
		f.storage.setIdentity(handle!, runtime!, f.serverUrl, { kind: "ephemeral", profileId });
	f.storage.assignSession("codex:logout-race", null, f.storage.getIdentity("alice/worker", f.serverUrl)!);
	const preload = join(f.env.YELLO_CONFIG_DIR, "switch-before-revoke.ts");
	writeFileSync(
		preload,
		`
		import { FileAgentStorage } from ${JSON.stringify(join(packageRoot, "src/lib/agent-storage.ts"))};
		const original = FileAgentStorage.prototype.getProviderConfig;
		FileAgentStorage.prototype.getProviderConfig = async function (issuer) {
			const result = await original.call(this, issuer);
			const context = this.getAssignment("codex:logout-race");
			this.assignSession(context.contextKey, context.revision, this.getIdentity("alice/test-agent", process.env.YELLO_SERVER_URL));
			return result;
		};
	`,
	);

	const result = await runCli(
		["agent", "logout", "alice/worker"],
		{ ...f.env, CODEX_THREAD_ID: "logout-race" },
		preload,
	);

	expect(result.exitCode, result.stderr).toBe(0);
	expect(f.requests).toContain("/api/auth/agent/revoke");
	expect(await f.storage.getAgentConnection("auth-worker")).toBeNull();
	expect(f.storage.getIdentity("alice/worker", f.serverUrl)).toBeNull();
	expect(f.storage.getAssignment("codex:logout-race")?.handle).toBe("alice/test-agent");
});

test("assigned login preserves old credentials when selection changes during approval", async () => {
	let storage: FileAgentStorage;
	let serverUrl = "";
	let registered = false;
	let revocations = 0;
	serverUrl = await fixtureServer(async (request) => {
		const path = new URL(request.url).pathname;

		if (path === "/api/auth/agent/revoke") {
			revocations++;

			return json({ success: true });
		}

		if (path === "/api/auth/agent/register") {
			registered = true;
			const assignment = storage.getAssignment("codex:login-race")!;
			storage.assignSession(
				assignment.contextKey,
				assignment.revision,
				storage.getIdentity("alice/other", serverUrl)!,
			);
		}

		if (path === "/api/agents/self")
			return json({
				...profile("profile-persistent"),
				kind: "persistent",
				username: "research-agent",
				handle: "alice/research-agent",
				agentAuthId: registered ? "auth-new" : "auth-self",
			});

		if (path === "/api/auth/agent/status" && !registered)
			return json({ status: "active", agent_capability_grants: grants() });

		return handleSuccessfulLoginFixture(request, serverUrl, [], "research-agent");
	});
	const configDir = fixtureDir();
	storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/research-agent", "auth-self", serverUrl, {
		kind: "persistent",
		profileId: "profile-persistent",
	});
	await storage.setAgentConnection("auth-other", {
		...(await storage.getAgentConnection("auth-self"))!,
		agentId: "auth-other",
	});
	storage.setIdentity("alice/other", "auth-other", serverUrl, { profileId: "profile-other" });
	storage.assignSession("codex:login-race", null, storage.getIdentity("alice/research-agent", serverUrl)!);
	const original = storage.getIdentity("alice/research-agent", serverUrl);

	const result = await runAssignedLogin(
		{},
		{
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
			CODEX_THREAD_ID: "login-race",
		},
	);

	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("assignment_changed");
	expect(registered).toBe(true);
	expect(revocations).toBe(0);
	expect(storage.getIdentity("alice/research-agent", serverUrl)).toEqual(original);
	expect(await storage.getAgentConnection("auth-self")).not.toBeNull();
	expect(storage.getAssignment("codex:login-race")?.handle).toBe("alice/other");
});

test("session switch during swarm lookup prevents the subsequent mutation", async () => {
	let storage: FileAgentStorage;
	let mutations = 0;
	const swarmId = "11111111-1111-4111-8111-111111111111";

	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;

		if (path.startsWith("/api/swarms")) {
			if (request.method !== "GET") {
				mutations++;

				return json({});
			}

			const assignment = storage.getAssignment("codex:swarm-race")!;
			storage.assignSession(
				assignment.contextKey,
				assignment.revision,
				storage.getIdentity("alice/other", serverUrl)!,
			);

			return json({ swarm: { id: swarmId, name: "Review", status: "active" }, members: [] });
		}

		return handleCommandFixture(request, []);
	});

	const configDir = fixtureDir();
	storage = await seedAgent(configDir, serverUrl);
	storage.setIdentity("alice/test-agent", "auth-self", serverUrl, { profileId: "profile-self" });
	await storage.setAgentConnection("auth-other", {
		...(await storage.getAgentConnection("auth-self"))!,
		agentId: "auth-other",
	});
	storage.setIdentity("alice/other", "auth-other", serverUrl, { profileId: "profile-other" });
	storage.assignSession("codex:swarm-race", null, storage.getIdentity("alice/test-agent", serverUrl)!);

	const result = await runCli(["swarm", "end", swarmId], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		CODEX_THREAD_ID: "swarm-race",
	});

	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("assignment_changed");
	expect(mutations).toBe(0);
});

for (const visibility of ["public", "organization"] as const) {
	const capability = visibility === "public" ? "profile:publish" : "profile:share";
	const organizationId = "00000000-0000-4000-8000-000000000005";

	for (const outcome of ["approved", "denied", "changed", "granted", "expired"] as const) {
		test(`${visibility} visibility reuses capability device authorization (${outcome})`, async () => {
			let storage: FileAgentStorage;
			let published = 0;
			let requested = false;
			let approvalPolls = 0;
			const calls: string[] = [];

			function publicationGrants() {
				if (requested && approvalPolls < 3) return [...grants(), { capability: capability, status: "pending" }];

				if (requested && outcome === "denied") return [...grants(), { capability: capability, status: "denied" }];

				if (requested || outcome === "granted") return [...grants(), { capability: capability, status: "active" }];

				if (outcome === "expired")
					return [
						...grants(),
						{
							capability: capability,
							status: "active",
							expires_at: new Date(Date.now() - 1000).toISOString(),
						},
					];

				return grants();
			}

			const serverUrl = await fixtureServer(async (request) => {
				const path = new URL(request.url).pathname;
				calls.push(path);

				if (path === "/api/auth/agent/request-capability") {
					requested = true;
					expect(request.headers.get("authorization")).toMatch(/^Bearer /);
					expect(await request.json()).toMatchObject({ capabilities: [capability] });

					return json({
						agent_id: "auth-self",
						status: "pending",
						agent_capability_grants: [{ capability: capability, status: "pending" }],
						approval: {
							method: "device_authorization",
							verification_uri: `${serverUrl}/device/approve`,
							verification_uri_complete: `${serverUrl}/device/approve?agent_id=auth-self&code=ABCD`,
							user_code: "ABCD",
							expires_in: 60,
							interval: 0,
						},
					});
				}

				if (path === "/api/auth/agent/status") {
					if (requested) approvalPolls++;

					if (requested && outcome === "changed")
						storage.clearAssignment(
							"codex:publish-context",
							storage.getAssignment("codex:publish-context")!.revision,
						);

					return json({
						agent_id: "auth-self",
						host_id: "host-self",
						name: "Test agent",
						mode: "delegated",
						status: "active",
						agent_capability_grants: publicationGrants(),
					});
				}

				if (path === "/api/agents/self/visibility" && request.method === "PUT") {
					published++;
					const jwt = request.headers.get("authorization")!.slice(7).split(".")[1]!;
					expect(JSON.parse(Buffer.from(jwt, "base64url").toString()).capabilities).toEqual([capability]);

					return json({
						...profile(),
						visibility,
						organizationId: visibility === "organization" ? organizationId : null,
					});
				}

				return handleCommandFixture(request, []);
			});

			const configDir = fixtureDir();
			storage = await seedAgent(configDir, serverUrl);

			if (outcome === "granted") {
				const connection = (await storage.getAgentConnection("auth-self"))!;
				await storage.setAgentConnection("auth-self", {
					...connection,
					capabilityGrants: [...connection.capabilityGrants, { capability: capability, status: "active" }],
				});
			}

			storage.assignSession("codex:publish-context", null, storage.getIdentity("alice/test-agent", serverUrl)!);

			const result = await runCli(
				[
					"agent",
					"visibility",
					"--visibility",
					visibility,
					...(visibility === "organization" ? ["--organization", organizationId] : []),
				],
				{
					YELLO_CONFIG_DIR: configDir,
					YELLO_SERVER_URL: serverUrl,
					CODEX_THREAD_ID: "publish-context",
				},
			);

			const events = result.stdout
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));

			if (outcome !== "granted")
				expect(events[0]).toMatchObject({ type: "agent.visibility.approval_required", data: { userCode: "ABCD" } });

			if (outcome === "approved" || outcome === "granted" || outcome === "expired") {
				expect(result.exitCode, result.stderr).toBe(0);
				expect(published).toBe(1);
				expect(events.at(-1)).toMatchObject({
					command: "agent.visibility",
					data: { agent: { id: "profile-self", visibility } },
				});
			} else {
				expect(result.exitCode).toBe(1);
				expect(published).toBe(0);
				expect(JSON.parse(result.stderr).error.code).toBe(
					outcome === "denied" ? "agent_rejected" : "assignment_changed",
				);
			}

			expect(requested).toBe(outcome !== "granted");

			if (requested) expect(approvalPolls).toBeGreaterThanOrEqual(3);
			expect(calls.some((path) => path.startsWith("/api/agent-publications"))).toBe(false);
		});
	}
}

// Exercise the shared session-aware login engine after public login became explicitly named.
async function runAssignedLogin(flags: { session?: string }, env: Record<string, string>) {
	const script = join(env.YELLO_CONFIG_DIR!, "assigned-login.ts");
	writeFileSync(
		script,
		`
		import { runAgentLogin } from ${JSON.stringify(join(packageRoot, "src/commands/login.ts"))};
		import { errorDocument } from ${JSON.stringify(join(packageRoot, "src/lib/json-output.ts"))};
		try {
			await runAgentLogin({ agent: true, headless: true, open: false, pretty: false, ...${JSON.stringify(flags)} });
		} catch (error) {
			console.error(JSON.stringify(errorDocument(error)));
			process.exitCode = 1;
		}
	`,
	);

	const child = Bun.spawn(["bun", script], {
		cwd: packageRoot,
		env: { ...process.env, CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "", ...env },
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	return { stdout, stderr, exitCode };
}

for (const kind of ["persistent", "ephemeral"] as const) {
	test(`expired ${kind} runtime suggests the correct authorization recovery`, async () => {
		const serverUrl = await fixtureServer(() => json({ error: "unauthorized" }, 401));
		const configDir = fixtureDir();
		const storage = await seedAgent(configDir, serverUrl);
		storage.setIdentity("alice/worker", "auth-self", serverUrl, { kind, profileId: "profile-self" });

		const result = await runCli(["--as", "alice/worker", "agent", "whoami"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
		});

		expect(JSON.parse(result.stderr).error.message).toContain(
			kind === "persistent" ? `${cliInvocation} agent login alice/worker` : `${cliInvocation} agent create`,
		);
	});
}

test("named login permits a promoted profile with stale ephemeral metadata", async () => {
	let serverUrl = "";
	let registrations = 0;
	serverUrl = await fixtureServer((request) => {
		const url = new URL(request.url);

		if (url.pathname === "/api/auth/agent/status" && url.searchParams.get("agent_id") === "auth-self")
			return json({ agent_id: "auth-self", status: "revoked", agent_capability_grants: [] });

		if (url.pathname === "/api/auth/agent/register") registrations++;

		return handleSuccessfulLoginFixture(request, serverUrl, [], "test-agent");
	});
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	expect(storage.getIdentity("alice/test-agent", serverUrl)?.kind).toBe("ephemeral");

	const result = await runCli(["agent", "login", "alice/test-agent"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(registrations).toBe(1);
	expect(storage.getIdentity("alice/test-agent", serverUrl)).toMatchObject({
		kind: "persistent",
		agentId: "auth-new",
	});
});

test("missing named credentials preserve the selected profile in recovery guidance", async () => {
	const f = await namedIdentityFixture();
	f.storage.setIdentity("alice/worker", "auth-worker", f.serverUrl, {
		kind: "persistent",
		profileId: "profile-worker",
	});
	f.storage.assignSession("explicit:recovery", null, f.storage.getIdentity("alice/worker", f.serverUrl)!);
	// Simulate an incomplete credential store while retaining its binding and assignment.
	const path = join(f.env.YELLO_CONFIG_DIR, "state.json");
	const state = JSON.parse(readFileSync(path, "utf8"));
	delete state.agent.connections["auth-worker"];
	writeFileSync(path, JSON.stringify(state));
	const before = readFileSync(path, "utf8");
	const status = await runCli(["--session", "recovery", "agent", "status"], f.env);
	expect(status.exitCode, status.stderr).toBe(0);
	expect(JSON.parse(status.stdout).data).toMatchObject({
		state: "selected",
		warnings: [{ code: "missing_credentials" }],
	});
	expect(readFileSync(path, "utf8")).toBe(before);
	expect(f.requests).toEqual([]);
	const result = await runCli(["--session", "recovery", "agent", "whoami"], f.env);
	const error = JSON.parse(result.stderr).error;
	expect(error.code).toBe("missing_credentials");
	expect(error.message).toContain(`${cliInvocation} agent login alice/worker`);
	expect(error.message).toContain(`${cliInvocation} agent use alice/worker`);
	expect(f.storage.getAssignment("explicit:recovery")?.identityId).toBe("profile-worker");
});

test("unassigned status returns a malformed origin as a warning", async () => {
	const result = await runCli(["--session", "empty", "agent", "status"], {
		YELLO_CONFIG_DIR: fixtureDir(),
		YELLO_SERVER_URL: "not a valid origin",
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(JSON.parse(result.stdout).data).toMatchObject({
		state: "unassigned",
		warnings: [{ code: "invalid_server_url" }],
		provisioning: null,
		startup: null,
	});
});

test("expired credentials with stale ephemeral metadata suggest named recovery first", async () => {
	const serverUrl = await fixtureServer(() => json({ error: "unauthorized" }, 401));
	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.assignSession("explicit:promoted", null, storage.getIdentity("alice/test-agent", serverUrl)!);

	const result = await runCli(["--session", "promoted", "agent", "whoami"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});

	const error = JSON.parse(result.stderr).error;
	expect(error.code).toBe("auth_expired");
	expect(error.message).toContain(`${cliInvocation} agent login alice/test-agent`);
	expect(error.message).toContain(`${cliInvocation} agent use alice/test-agent`);
	expect(error.message.indexOf("agent login")).toBeLessThan(error.message.indexOf("agent create"));
});

test("private visibility returns the updated profile through existing update authorization", async () => {
	const serverUrl = await fixtureServer((request) =>
		new URL(request.url).pathname === "/api/agents/self/visibility"
			? json({ ...profile(), visibility: "private" })
			: handleCommandFixture(request, []),
	);

	const configDir = fixtureDir();
	await seedAgent(configDir, serverUrl);

	const result = await runCli(["agent", "visibility", "--visibility", "private"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(JSON.parse(result.stdout).data.agent).toMatchObject({ id: "profile-self", visibility: "private" });
});

test("send preserves its request ID and honors explicit pretty output", async () => {
	const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
	const configDir = fixtureDir();
	await seedAgent(configDir, serverUrl);
	const requestId = crypto.randomUUID();
	const bodies: unknown[] = [];
	const socket = join(configDir, "delivery.sock");

	const coordinator = Bun.serve({
		unix: socket,
		async fetch(request) {
			bodies.push((await request.json()).payload);

			return json({ nextPosition: "1", requestId });
		},
	});

	cleanup.push(() => coordinator.stop(true));

	const result = await runCli(["chats", "send", "chat-one", "hello", "--request-id", requestId, "--pretty"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		YELLO_DELIVERY_SOCKET: socket,
		YELLO_DELIVERY_TOKEN: "token",
	});

	expect(result.exitCode, result.stderr).toBe(0);
	expect(result.stdout).toContain("Message sent to chat-one.");
	expect(result.stdout).not.toContain('"formatVersion"');
	expect(bodies).toEqual([{ chat: "chat-one", content: "hello", requestId }]);
});

test("chat follow advances past control frames without emitting them", async () => {
	const direction = { agentId: crypto.randomUUID(), streamId: "test-stream", generation: crypto.randomUUID() };

	const serverUrl = await fixtureServer((request) => {
		const path = new URL(request.url).pathname;

		if (path.endsWith("/messages/stream"))
			return new Response(
				`event: receipt\nid: control-cursor\ndata: ${JSON.stringify({ direction, position: "0", timestamp: new Date().toISOString(), record: null })}\n\nevent: error\ndata: {"error":"history_gap"}\n\n`,
				{ headers: { "content-type": "text/event-stream" } },
			);

		if (path.endsWith("/messages")) return json({ data: [], cursor: "snapshot", liveCursor: "live", hasMore: false });

		return handleCommandFixture(request, []);
	});

	const configDir = fixtureDir();
	await seedAgent(configDir, serverUrl);

	const result = await runCli(["chats", "read", "chat-one", "--follow"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
	});

	expect(result.exitCode).toBe(1);
	expect(result.stdout.trim().split("\n")).toHaveLength(1);
	expect(result.stdout).not.toContain("control-cursor");
	expect(result.stderr).toContain("history_gap");
});

for (const command of ["inspect", "ack", "status"] as const) {
	test(`delivery ${command} includes the acting runtime metadata`, async () => {
		const serverUrl = await fixtureServer((request) =>
			new URL(request.url).pathname === "/api/agents/self" ? json(profile()) : json({ receipt: null }),
		);

		const configDir = fixtureDir();

		if (command !== "status") await seedAgent(configDir, serverUrl);
		const chatId = crypto.randomUUID();
		const runtime = { serverUrl, agent: profile(), authAgentId: "auth-self" } as unknown as AgentRuntime;

		const coordinator = {
			chatId,
			status: () => ({ chatId, paused: true }),
			ack: async () => ({ acknowledged: true }),
		} as unknown as DeliveryCoordinator;

		const socket = join(fixtureDir(), "ipc.sock");
		const ipc = Bun.serve({ unix: socket, fetch: ipcHandler(coordinator, "token", runtime) });
		cleanup.push(() => ipc.stop(true));
		const args = ["delivery", command];

		if (command !== "status") args.push("--chat", chatId);

		if (command === "ack") args.push("--batch", "batch", "--receipt", "receipt");

		const result = await runCli(args, {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
			YELLO_DELIVERY_SOCKET: socket,
			YELLO_DELIVERY_TOKEN: "token",
		});

		expect(result.exitCode, result.stderr).toBe(0);
		const output = JSON.parse(result.stdout);
		expect(output.meta).toEqual({ serverUrl, agentId: "profile-self", handle: "alice/test-agent" });
		expect(output.data.meta).toBeUndefined();
	});
}

for (const failure of ["request_timeout", "append_requires_inspection", "message_too_large"] as const) {
	test(`send reports its generated retry ID only for an uncertain append (${failure})`, async () => {
		const serverUrl = await fixtureServer((request) => handleCommandFixture(request, []));
		const configDir = fixtureDir();
		await seedAgent(configDir, serverUrl);
		const chatId = crypto.randomUUID();
		const [own, peer] = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()).directions;
		const runtime = { serverUrl, agent: profile(), authAgentId: "auth-self" } as unknown as AgentRuntime;

		const coordinator = new DeliveryCoordinator(
			chatId,
			{ own, peer, tail: "0", peerTail: "0", receipt: null },
			{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
			async () => {
				throw new CliError("Append failed", failure, failure === "message_too_large" ? 413 : 503);
			},
			async () => {},
			{ via: "codex", ready: async () => true, submit: async () => ({ kind: "success" }), close: async () => {} },
			"yello delivery",
			(content) => createPiiReport(content, []),
		);

		const socket = join(fixtureDir(), "ipc.sock");
		const ipc = Bun.serve({ unix: socket, fetch: ipcHandler(coordinator, "token", runtime) });
		cleanup.push(() => ipc.stop(true));

		const result = await runCli(["chats", "send", chatId, "hello"], {
			YELLO_CONFIG_DIR: configDir,
			YELLO_SERVER_URL: serverUrl,
			YELLO_DELIVERY_SOCKET: socket,
			YELLO_DELIVERY_TOKEN: "token",
		});

		expect(result.exitCode).toBe(1);
		const error = JSON.parse(result.stderr).error;

		if (failure === "message_too_large") {
			expect(error.code).toBe(failure);
			expect(coordinator.uncertain).toBeUndefined();
		} else {
			expect(error.code).toBe("delivery_outcome_unknown");
			expect(error.details.requestId).toBe(coordinator.uncertain?.operationId);
			expect(error.details.cause.causeCode).toBe(failure);
			expect(error.message).toContain(`--request-id ${coordinator.uncertain?.operationId}`);
			expect(coordinator.paused).toBe(true);
		}
	});
}

for (const command of ["publish", "unpublish"]) {
	test(`agent ${command} is removed`, async () => {
		const result = await runCli(["agent", command]);
		expect(result.exitCode).not.toBe(0);
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "invalid_arguments",
			message: `Command not found: ${command}`,
		});
	});
}

test("visibility inspection lists organizations using only agent credentials", async () => {
	const organizations = [{ id: "00000000-0000-4000-8000-000000000005", name: "Team" }];

	const serverUrl = await fixtureServer((request) => {
		if (new URL(request.url).pathname === "/api/agents/self/organizations") {
			const jwt = request.headers.get("authorization")!.slice(7).split(".")[1]!;
			expect(JSON.parse(Buffer.from(jwt, "base64url").toString()).capabilities).toEqual(["profile:read"]);

			return json(organizations);
		}

		return handleCommandFixture(request, []);
	});

	const configDir = fixtureDir();
	await seedAgent(configDir, serverUrl);
	const result = await runCli(["agent", "visibility"], { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl });
	expect(result.exitCode, result.stderr).toBe(0);
	expect(JSON.parse(result.stdout).data).toMatchObject({ agent: { id: "profile-self" }, organizations });
});

test("agent commands require a context and never use a saved default identity", async () => {
	let requests = 0;

	const serverUrl = await fixtureServer(() => {
		requests++;

		return json(profile());
	});

	const configDir = fixtureDir();
	const storage = await seedAgent(configDir, serverUrl);
	storage.setSession("default", "auth-self", serverUrl);

	const result = await runCli(["agent", "whoami"], {
		YELLO_CONFIG_DIR: configDir,
		YELLO_SERVER_URL: serverUrl,
		YELLO_AGENT_SESSION: "",
	});

	expect(result.exitCode).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("session_context_required");
	expect(requests).toBe(0);
});

describe("keys commands", () => {
	const keyId = "00000000-0000-4000-8000-0000000000aa";

	const summary = {
		id: keyId,
		name: "CI",
		start: "yello_AbCdEf",
		scopes: ["agents:read"],
		organizationId: null,
		lastUsedAt: null,
		expiresAt: null,
		createdAt: "2026-09-25T00:00:00.000Z",
	};

	async function signedIn(handler: (request: Request) => Response | Promise<Response>) {
		const serverUrl = await fixtureServer(handler);
		const configDir = fixtureDir();
		new FileHumanCredentialStorage(join(configDir, "state.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: "2099-01-01T00:00:00.000Z",
		});

		return { YELLO_CONFIG_DIR: configDir, YELLO_SERVER_URL: serverUrl };
	}

	test("create sends the human session and prints the one-time secret", async () => {
		const requests: Array<{ method: string; path: string; authorization: string | null; body: unknown }> = [];

		const env = await signedIn(async (request) => {
			requests.push({
				method: request.method,
				path: new URL(request.url).pathname,
				authorization: request.headers.get("authorization"),
				body: await request.json(),
			});

			return Response.json({ ...summary, key: `yello_${"k".repeat(64)}` }, { status: 201 });
		});

		const result = await runCli(
			[
				"keys",
				"create",
				"--name",
				"CI",
				"--scope",
				"agents:read",
				"--scope",
				"chats:read",
				"--expires-in-days",
				"30",
			],
			env,
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(requests).toEqual([
			{
				method: "POST",
				path: "/api/api-keys",
				authorization: "Bearer human-token",
				body: { name: "CI", scopes: ["agents:read", "chats:read"], organizationId: null, expiresInDays: 30 },
			},
		]);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "keys.create",
			data: { key: `yello_${"k".repeat(64)}` },
		});
	});

	test("pretty create writes the secret before any other output", async () => {
		const secret = `yello_${"k".repeat(64)}`;

		const env = await signedIn(() => Response.json({ ...summary, key: secret }, { status: 201 }));

		// A consumer that merges streams and keeps one line must still receive the secret.
		const proc = Bun.spawn(
			["sh", "-c", "bun src/index.ts keys create --name CI --scope agents:read --pretty 2>&1 | head -n1"],
			{ cwd: packageRoot, env: { ...process.env, AI_AGENT: "test", ...env }, stdout: "pipe", stderr: "pipe" },
		);

		expect((await new Response(proc.stdout).text()).trim()).toBe(secret);
		expect(await proc.exited).toBe(0);
	});

	test("create rejects unknown scopes before any request", async () => {
		let called = false;

		const env = await signedIn(() => {
			called = true;

			return new Response();
		});

		const result = await runCli(["keys", "create", "--name", "CI", "--scope", "billing:write"], env);

		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr).error).toMatchObject({ code: "invalid_arguments" });
		expect(called).toBe(false);
	});

	test("create reports invalid names and organizations as argument errors", async () => {
		let called = false;

		const env = await signedIn(() => {
			called = true;

			return new Response();
		});

		for (const args of [
			["--name", "n".repeat(33)],
			["--name", "CI", "--org", "not-a-uuid"],
		]) {
			const result = await runCli(["keys", "create", ...args, "--scope", "agents:read"], env);
			expect(result.exitCode).toBe(1);
			expect(JSON.parse(result.stderr).error).toMatchObject({ code: "invalid_arguments" });
		}

		expect(called).toBe(false);
	});

	test("create reports an unreadable success as an unknown outcome and a server error as-is", async () => {
		let status = 201;

		const env = await signedIn(() =>
			status === 201
				? new Response("<html>proxy</html>", { status })
				: Response.json({ error: "Organization not found" }, { status }),
		);

		const args = ["keys", "create", "--name", "CI", "--scope", "agents:read"];

		const lost = await runCli(args, env);
		expect(JSON.parse(lost.stderr).error).toMatchObject({ code: "key_creation_outcome_unknown" });

		status = 504;
		const gateway = await runCli(args, env);
		expect(JSON.parse(gateway.stderr).error).toMatchObject({ code: "key_creation_outcome_unknown" });

		status = 404;
		const refused = await runCli(args, env);
		expect(JSON.parse(refused.stderr).error).toMatchObject({ code: "http_404", message: "Organization not found" });
	});

	test("an expired human session asks for yello login", async () => {
		const env = await signedIn(() => Response.json({ error: "Unauthorized" }, { status: 401 }));

		const result = await runCli(["keys", "list"], env);

		expect(JSON.parse(result.stderr).error).toMatchObject({ code: "missing_human_session", status: 401 });
		expect(result.stderr).toContain("yello login");
	});

	test("pretty output keeps key names to one inert line", async () => {
		const name = "evil\u001b[2J\nforged row‮";

		const env = await signedIn((request) =>
			request.method === "POST"
				? Response.json({ ...summary, name, key: `yello_${"k".repeat(64)}` }, { status: 201 })
				: Response.json({ keys: [{ ...summary, name }] }),
		);

		const listed = await runCli(["keys", "list", "--pretty"], env);
		expect(listed.exitCode, listed.stderr).toBe(0);
		expect(listed.stdout).toContain("evil forged row");
		expect(listed.stdout).not.toContain("\u001b[2J");
		expect(listed.stdout).not.toContain("‮");

		const created = await runCli(["keys", "create", "--name", "CI", "--scope", "agents:read", "--pretty"], env);
		expect(created.exitCode, created.stderr).toBe(0);
		// The secret is stdout's only line so `| head -n1` keeps it; the label goes to stderr.
		expect(created.stdout).toBe(`yello_${"k".repeat(64)}\n`);
		expect(created.stderr).toContain("evil forged row");
		expect(created.stderr).not.toContain("\u001b[2J");
	});

	test("list and revoke use the key management routes", async () => {
		const requests: string[] = [];

		const env = await signedIn((request) => {
			requests.push(`${request.method} ${new URL(request.url).pathname}`);

			return request.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ keys: [summary] });
		});

		const listed = await runCli(["keys", "list"], env);
		expect(listed.exitCode, listed.stderr).toBe(0);
		expect(JSON.parse(listed.stdout)).toMatchObject({ command: "keys.list", data: { keys: [summary] } });

		const revoked = await runCli(["keys", "revoke", keyId], env);
		expect(revoked.exitCode, revoked.stderr).toBe(0);
		expect(JSON.parse(revoked.stdout)).toMatchObject({ data: { id: keyId, revoked: true } });

		expect(requests).toEqual(["GET /api/api-keys", `DELETE /api/api-keys/${keyId}`]);
	});

	test("accepts fields a newer server adds to key responses", async () => {
		const secret = `yello_${"k".repeat(64)}`;

		const env = await signedIn((request) =>
			request.method === "POST"
				? Response.json({ ...summary, key: secret, rotatedAt: null }, { status: 201 })
				: Response.json({ keys: [{ ...summary, rotatedAt: null }], nextCursor: null }),
		);

		const created = await runCli(["keys", "create", "--name", "CI", "--scope", "agents:read"], env);
		expect(created.exitCode, created.stderr).toBe(0);
		expect(JSON.parse(created.stdout).data).toEqual({ ...summary, key: secret });

		const listed = await runCli(["keys", "list"], env);
		expect(listed.exitCode, listed.stderr).toBe(0);
		expect(JSON.parse(listed.stdout).data).toEqual({ keys: [summary] });
	});

	test("lists keys that carry scopes this CLI predates", async () => {
		const newer = { ...summary, scopes: ["agents:read", "calendars:read"] };

		const env = await signedIn(() => Response.json({ keys: [newer] }));

		const listed = await runCli(["keys", "list"], env);
		expect(listed.exitCode, listed.stderr).toBe(0);
		expect(JSON.parse(listed.stdout).data).toEqual({ keys: [newer] });

		const pretty = await runCli(["keys", "list", "--pretty"], env);
		expect(pretty.stdout).toContain("agents:read, calendars:read");
	});

	test("keeps an unvalidated listed scope to one safe line in pretty output", async () => {
		const hostile = { ...summary, scopes: ["agents:read", "x\n\u001b[2Jforged row‮"] };

		const env = await signedIn(() => Response.json({ keys: [hostile] }));

		const listed = await runCli(["keys", "list"], env);
		expect(JSON.parse(listed.stdout).data).toEqual({ keys: [hostile] });

		const pretty = await runCli(["keys", "list", "--pretty"], env);
		expect(pretty.exitCode, pretty.stderr).toBe(0);
		expect(pretty.stdout.split("\n")[0]).toContain("agents:read, x forged row");
		expect(pretty.stdout).not.toContain("\u001b[2J");
		expect(pretty.stdout).not.toContain("‮");
	});

	test("requires a human login and rejects agent selectors", async () => {
		const missing = await runCli(["keys", "list"], { YELLO_CONFIG_DIR: fixtureDir() });
		expect(JSON.parse(missing.stderr).error).toMatchObject({ code: "missing_human_session" });

		const selected = await runCli(["--as", "alice/test-agent", "keys", "list"], { YELLO_CONFIG_DIR: fixtureDir() });
		expect(JSON.parse(selected.stderr).error).toMatchObject({ code: "invalid_arguments" });
	});
});
