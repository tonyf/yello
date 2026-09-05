import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair, type ProviderConfig } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";

const cleanup: Array<() => void> = [];
afterEach(() => {
	while (cleanup.length) cleanup.pop()?.();
});
const swarmId = "01900000-0000-7000-8000-000000000001";
const profile = (username = "coordinator") => ({
	id: `profile-${username}`,
	kind: "ephemeral",
	name: username,
	username,
	handle: `alice/${username}`,
	description: null,
	image: null,
	visibility: "private",
	userId: "user-one",
	organizationId: null,
	agentAuthId: `auth-${username}`,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
});

async function fixture(
	options: {
		failEnroll?: string;
		missingHuman?: boolean;
		expiredHuman?: boolean;
		wrongOwner?: boolean;
		expiredParent?: boolean;
		delayRegistration?: boolean;
	} = {},
) {
	const configDir = mkdtempSync(join(tmpdir(), "yello-creation-"));
	cleanup.push(() => rmSync(configDir, { recursive: true, force: true }));
	const requests: Array<{ path: string; method: string; body: unknown; authorization: string | null }> = [];
	const capabilities = DEFAULT_AGENT_CAPABILITIES;
	const grants = capabilities.map((capability) => ({ capability, status: "active" as const }));
	const workers = new Map<string, ReturnType<typeof profile>>();
	function swarmResponse(path: string, method: string, body?: { username?: string }) {
		const swarm = { id: swarmId, name: "checkout-fix", status: "active", visibility: "private" };
		if (path === "/api/swarms")
			return method === "POST"
				? Response.json({ swarm, membership: { status: "active" } }, { status: 201 })
				: Response.json({ data: [{ swarm, membership: { status: "active" } }], pagination: { hasMore: false } });
		if (path === `/api/swarms/${swarmId}`)
			return Response.json({
				swarm,
				membership: { status: "active" },
				members: [],
				canManage: true,
				pagination: { hasMore: false },
			});
		if (path === `/api/swarms/${swarmId}/members`) {
			if (options.failEnroll === "all" || body?.username === options.failEnroll)
				return Response.json({ error: "agent_inactive", message: "Agent runtime is not active" }, { status: 409 });
			return Response.json({ member: { handle: `alice/${body?.username}` }, created: true }, { status: 201 });
		}
		return Response.json({ error: `Unexpected ${method} ${path}` }, { status: 500 });
	}
	function authenticationResponse(path: string, subject: string, body: Record<string, string>): Response | undefined {
		switch (path) {
			case "/api/agents/self":
				return options.expiredParent && subject === "auth-coordinator"
					? Response.json({ error: "expired" }, { status: 401 })
					: Response.json(workers.get(subject) ?? profile());
			case "/.well-known/agent-configuration":
				return Response.json(provider);
			case "/api/auth/capability/list":
				return Response.json({
					capabilities: capabilities.map((name) => ({ name, description: name })),
					has_more: false,
				});
			case "/api/auth/get-session":
				return Response.json(
					options.expiredHuman
						? null
						: {
								user: {
									id: options.wrongOwner ? "other-owner" : "user-one",
									username: "alice",
									name: "Alice",
									email: "alice@example.test",
								},
								session: { id: "human-session", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
							},
				);
			case "/api/auth/host/create":
				return Response.json({ hostId: "host-one", status: "active", default_capabilities: capabilities });
			case "/api/auth/agent/register": {
				const id = crypto.randomUUID();
				workers.set(id, { ...profile(body.name), agentAuthId: id });
				return Response.json({
					agent_id: id,
					host_id: "host-one",
					name: body.name,
					mode: "delegated",
					status: "active",
					agent_capability_grants: grants,
				});
			}
			case "/api/agents/ephemeral/bootstrap": {
				const worker = { ...profile(body.username), agentAuthId: body.agentId };
				workers.set(body.agentId, worker);
				return Response.json(worker, { status: 201 });
			}
		}
	}
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const body = request.method === "POST" ? await request.json() : undefined;
			requests.push({
				path: url.pathname,
				method: request.method,
				body,
				authorization: request.headers.get("authorization"),
			});
			const token = request.headers.get("authorization")?.split(" ")[1];
			const subject = token?.includes(".")
				? JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub
				: undefined;
			if (options.delayRegistration && url.pathname === "/api/auth/agent/register") await Bun.sleep(100);
			const authentication = authenticationResponse(url.pathname, subject, body ?? {});
			if (authentication) return authentication;
			if (url.pathname.startsWith("/api/profiles/alice/"))
				return Response.json({
					agent: profile(url.pathname.split("/").at(-1)),
					owner: { username: "alice", name: "Alice" },
				});
			return swarmResponse(url.pathname, request.method, body);
		},
	});
	cleanup.push(() => server.stop(true));
	const serverUrl = `http://localhost:${server.port}`;
	const storage = new FileAgentStorage(join(configDir, "agent-auth-v2/state.json"));
	const issuer = `${serverUrl}/api/auth`;
	const provider: ProviderConfig = {
		version: "1",
		provider_name: "Yello",
		description: "Test",
		issuer,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { register: "/agent/register", status: "/agent/status", revoke: "/agent/revoke" },
	};
	await storage.setProviderConfig(issuer, provider);
	await storage.setAgentConnection("auth-coordinator", {
		agentId: "auth-coordinator",
		hostId: "host-one",
		providerName: "Yello",
		issuer,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active" })),
		createdAt: Date.now(),
	});
	storage.setSession("default", "auth-coordinator", serverUrl);
	storage.setIdentity("alice/coordinator", "auth-coordinator", serverUrl, { name: "Coordinator", kind: "ephemeral" });
	if (!options.missingHuman)
		new FileHumanCredentialStorage(join(configDir, "credentials.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
		});
	const run = async (args: string[]) => {
		const process = Bun.spawn(["bun", "src/index.ts", ...args], {
			cwd: join(import.meta.dir, "../.."),
			env: {
				...Bun.env,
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
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(process.stdout).text(),
			new Response(process.stderr).text(),
			process.exited,
		]);
		return { stdout, stderr, exitCode };
	};
	return { run, requests, storage, configDir, serverUrl, workers };
}

describe("recoverable swarm creation", () => {
	for (const args of [
		["--agents", "malformed"],
		["--agents", "bob/worker"],
		["--spawn", "!bad"],
		["--visibility", "wrong"],
		["--visibility", "organization"],
	])
		test(`rejects ${args.join(" ")} before creating a swarm`, async () => {
			const f = await fixture();
			const result = await f.run(["swarm", "create", "checkout-fix", ...args]);
			expect(result.exitCode).not.toBe(0);
			expect(f.requests.some((request) => request.method === "POST")).toBe(false);
		});

	for (const scenario of ["missingHuman", "expiredHuman", "wrongOwner"] as const)
		test(`rejects ${scenario} before creating a swarm`, async () => {
			const f = await fixture({ [scenario]: true });
			const result = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker"]);
			expect(JSON.parse(result.stderr).error.code).toBe(
				scenario === "wrongOwner" ? "not_owned" : "frictionless_agent_required",
			);
			expect(f.requests.some((request) => request.method === "POST")).toBe(false);
		});

	test("keeps the child assignment and session when enrollment fails", async () => {
		const f = await fixture({ failEnroll: "all" });
		const result = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker"]);
		expect(result.exitCode).not.toBe(0);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr).error;
		expect(error.code).toBe("swarm_setup_incomplete");
		const assignment = error.details.assignments[0];
		expect(assignment.enrolled).toBe(false);
		expect(assignment.recoveryCommand).toBe(
			`YELLO_SERVER_URL=${f.serverUrl} YELLO_CONFIG_DIR=${f.configDir} yello --as alice/coordinator swarm add ${swarmId} --agents ${assignment.agent.handle}`,
		);
		const binding = f.storage.getSession(
			`explicit:${assignment.session.requiredEnvironment.YELLO_AGENT_SESSION}`,
			f.serverUrl,
		);
		expect(binding?.agentId).toBe(assignment.agent.agentAuthId);
		expect(f.requests.filter((request) => request.path === "/api/auth/agent/register")).toHaveLength(1);
		expect(f.requests.some((request) => request.path === "/api/agents/ephemeral/bootstrap")).toBe(true);
		expect(f.storage.getSession("default", f.serverUrl)?.agentId).toBe("auth-coordinator");
		expect(f.storage.getIdentity("alice/coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
	});

	test("reports mixed member enrollment as an error with successful members and retry commands", async () => {
		const f = await fixture({ failEnroll: "worker-two" });
		const result = await f.run(["swarm", "add", swarmId, "--agents", "alice/worker-one,alice/worker-two"]);
		expect(result.exitCode).not.toBe(0);
		const details = JSON.parse(result.stderr).error.details;
		expect(details.members).toEqual([{ handle: "alice/worker-one", created: true }]);
		expect(details.failed[0].recoveryCommand).toContain("--agents alice/worker-two");
	});

	test("repeated labels register distinct workers and preserve the coordinator session", async () => {
		const f = await fixture();
		const result = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker,worker"]);
		expect(result.exitCode).toBe(0);
		const assignments = JSON.parse(result.stdout).data.assignments;
		expect(assignments).toHaveLength(2);
		expect(assignments.every((assignment: { enrolled: boolean }) => assignment.enrolled)).toBe(true);
		expect(
			new Set(assignments.map((assignment: { agent: { username: string } }) => assignment.agent.username)).size,
		).toBe(2);
		expect(f.workers.size).toBe(2);
		expect(f.storage.getSession("default", f.serverUrl)?.agentId).toBe("auth-coordinator");
	});

	test("pretty partial errors include the created worker, session and enrollment recovery", async () => {
		const f = await fixture({ failEnroll: "all" });
		const result = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker", "--pretty"]);
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("Agent runtime is not active");
		expect(result.stderr).toContain("YELLO_AGENT_SESSION=agent-");
		expect(result.stderr).toContain(`swarm add ${swarmId} --agents alice/`);
	});

	test("rejects invalid names before provisioning", async () => {
		const f = await fixture();
		const child = await f.run(["agent", "create", "--name", "x".repeat(101)]);
		expect(JSON.parse(child.stderr).error.code).toBe("invalid_arguments");
		const swarm = await f.run(["swarm", "create", "!invalid"]);
		expect(JSON.parse(swarm.stderr).error.code).toBe("invalid_arguments");
		expect(f.requests.some((request) => request.method === "POST")).toBe(false);
	});

	test("rejects a stale coordinator before creating a swarm", async () => {
		const f = await fixture({ expiredParent: true });
		const result = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker"]);
		expect(JSON.parse(result.stderr).error.code).toBe("auth_expired");
		expect(f.requests.every((request) => request.path === "/api/agents/self")).toBe(true);
	});
});

test("concurrent worker provisioning serializes host defaults and preserves human and coordinator", async () => {
	const f = await fixture({ delayRegistration: true });
	const human = new FileHumanCredentialStorage(join(f.configDir, "credentials.json"));
	const originalHuman = human.get(f.serverUrl);
	const originalCoordinator = f.storage.getSession("default", f.serverUrl);
	const results = await Promise.all([
		f.run(["agent", "create", "--name", "Worker one", "--username", "worker-one"]),
		f.run(["agent", "create", "--name", "Worker two", "--username", "worker-two"]),
	]);
	for (const result of results) {
		expect(result.exitCode, result.stderr).toBe(0);
		const data = JSON.parse(result.stdout).data;
		expect(
			f.storage.getSession(`explicit:${data.session.requiredEnvironment.YELLO_AGENT_SESSION}`, f.serverUrl)?.agentId,
		).toBe(data.agent.agentAuthId);
	}
	const stages = f.requests
		.map(({ path }) => path)
		.filter((path) =>
			["/api/auth/host/create", "/api/auth/agent/register", "/api/agents/ephemeral/bootstrap"].includes(path),
		);
	expect(stages).toEqual(
		Array(2).fill(["/api/auth/host/create", "/api/auth/agent/register", "/api/agents/ephemeral/bootstrap"]).flat(),
	);
	expect(human.get(f.serverUrl)).toEqual(originalHuman);
	expect(f.storage.getSession("default", f.serverUrl)).toEqual(originalCoordinator);
	expect(f.workers.size).toBe(2);
});
