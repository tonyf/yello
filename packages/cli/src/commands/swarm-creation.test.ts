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

const memberOrganizationId = "00000000-0000-4000-8000-000000000005";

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

	const controls = {
		failWorkerSelf: false,
		failRevoke: false,
		loseBootstrapResponse: false,
		failRegistration: false,
		failCommit: false,
		unboundWorker: false,
		pendingStatus: 0,
		runtimeStatus: "active",
		peerDescription: "",
	};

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
				members: [
					{
						handle: "alice/peer",
						agentProfileId: "profile-peer",
						status: "active",
						description: controls.peerDescription,
					},
				],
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

	function workerResponse(path: string, body: Record<string, string>): Response | undefined {
		switch (path) {
			case "/api/auth/agent/status":
				if (controls.pendingStatus-- > 0)
					return Response.json({ status: "pending", agent_capability_grants: grants });

				return Response.json({ status: controls.runtimeStatus, agent_capability_grants: grants });
			case "/api/auth/agent/revoke":
				return Response.json({}, { status: controls.failRevoke ? 500 : 200 });
			case "/api/auth/agent/register": {
				if (controls.failRegistration) return Response.json({ error: "temporary" }, { status: 500 });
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
				controls.unboundWorker = false;

				return Response.json(worker, { status: controls.loseBootstrapResponse ? 500 : 201 });
			}
		}
	}

	function selfResponse(subject: string): Response {
		const worker = workers.get(subject);

		if (worker && controls.unboundWorker) return Response.json({ error: "unbound" }, { status: 403 });

		if (worker && controls.failCommit) storage.setIdentity(worker.handle, "auth-coordinator", serverUrl);

		if (controls.failWorkerSelf && workers.has(subject))
			return Response.json({ error: "temporary" }, { status: 500 });

		return options.expiredParent && subject === "auth-coordinator"
			? Response.json({ error: "expired" }, { status: 401 })
			: Response.json(workers.get(subject) ?? profile());
	}

	function authenticationResponse(path: string, subject: string): Response | undefined {
		switch (path) {
			case "/api/agents/self":
				return selfResponse(subject);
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
			case "/api/auth/organization/list":
				return Response.json([{ id: memberOrganizationId, name: "Payments", slug: "payments" }]);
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

			const authentication =
				workerResponse(url.pathname, body ?? {}) ?? authenticationResponse(url.pathname, subject);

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
	const storage = new FileAgentStorage(join(configDir, "state.json"));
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
	storage.setSession("explicit:coordinator", "auth-coordinator", serverUrl);
	storage.setProvisioning("explicit:coordinator", serverUrl, {
		name: "Coordinator",
		username: "coordinator",
		phase: "complete",
		agentId: "auth-coordinator",
		identities: [],
	});
	storage.setIdentity("alice/coordinator", "auth-coordinator", serverUrl, { name: "Coordinator", kind: "ephemeral" });

	if (!options.missingHuman)
		new FileHumanCredentialStorage(join(configDir, "state.json")).set(serverUrl, {
			accessToken: "human-token",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
		});

	const run = async (args: string[], session = "coordinator") => {
		const process = Bun.spawn(["bun", "src/index.ts", ...args], {
			cwd: join(import.meta.dir, "../.."),
			env: {
				...Bun.env,
				AI_AGENT: "test",
				CODEX_THREAD_ID: "",
				CLAUDE_CODE_SESSION_ID: "",
				YELLO_AGENT_SESSION: session,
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

	return { run, requests, storage, configDir, serverUrl, workers, controls };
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
		expect(assignment.recoveryCommand).toEndWith(
			`--as alice/coordinator swarm add ${swarmId} --agents ${assignment.agent.handle}`,
		);

		const binding = f.storage.getSession(
			`explicit:${assignment.session.requiredEnvironment.YELLO_AGENT_SESSION}`,
			f.serverUrl,
		);

		expect(binding?.agentId).toBe(assignment.agent.agentAuthId);
		expect(f.requests.filter((request) => request.path === "/api/auth/agent/register")).toHaveLength(1);
		expect(f.requests.some((request) => request.path === "/api/agents/ephemeral/bootstrap")).toBe(true);
		expect(f.storage.getSession("explicit:coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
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
		expect(f.storage.getSession("explicit:coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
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

	test("created and spawned workers take an explicit visibility, otherwise the server default", async () => {
		const f = await fixture();
		const bootstraps = () => f.requests.filter(({ path }) => path === "/api/agents/ephemeral/bootstrap");
		const organizationId = memberOrganizationId;

		const created = await f.run(["agent", "create", "--name", "Reviewer", "--visibility", "private"]);
		expect(created.exitCode, created.stderr).toBe(0);
		expect(bootstraps().at(-1)?.body).toMatchObject({ visibility: "private", organizationId: null });

		const scoped = await f.run([
			"swarm",
			"create",
			"checkout-fix",
			"--spawn",
			"worker",
			"--spawn-visibility",
			"organization",
			"--spawn-organization",
			organizationId,
		]);

		expect(scoped.exitCode, scoped.stderr).toBe(0);
		expect(bootstraps().at(-1)?.body).toMatchObject({ visibility: "organization", organizationId });

		const defaulted = await f.run(["agent", "create", "--name", "Default"]);
		expect(defaulted.exitCode, defaulted.stderr).toBe(0);
		expect(bootstraps().at(-1)?.body).not.toHaveProperty("visibility");
		expect(bootstraps()).toHaveLength(3);
	});

	test.each([
		"agent create --visibility secret",
		"agent create --visibility organization",
		"agent create --organization 00000000-0000-4000-8000-000000000005",
		"agent create --resume agent-missing --visibility private",
		"swarm create checkout-fix --spawn worker --spawn-visibility secret",
		"swarm create checkout-fix --spawn-visibility private",
		"swarm create checkout-fix --spawn worker --spawn-organization 00000000-0000-4000-8000-000000000005",
	])("rejects invalid worker visibility before provisioning: %s", async (command) => {
		const args = command.split(" ");
		const f = await fixture();
		const result = await f.run(args);
		expect(JSON.parse(result.stderr).error.code).toBe("invalid_arguments");
		expect(f.requests.some((request) => request.method === "POST")).toBe(false);
	});

	test("an organization the owner doesn't belong to registers no runtime and creates no swarm", async () => {
		const f = await fixture();
		const other = crypto.randomUUID();
		const registrations = () => f.requests.filter(({ path }) => path === "/api/auth/agent/register");

		const created = await f.run(["agent", "create", "--visibility", "organization", "--organization", other]);
		const error = JSON.parse(created.stderr).error;
		expect(error.code).toBe("organization_not_found");
		expect(error.details.cleanupCommand).toContain("--cancel");

		const swarm = await f.run([
			"swarm",
			"create",
			"checkout-fix",
			"--spawn",
			"worker",
			"--spawn-visibility",
			"organization",
			"--spawn-organization",
			other,
		]);

		expect(JSON.parse(swarm.stderr).error.code).toBe("organization_not_found");
		expect(registrations()).toHaveLength(0);
		expect(f.requests.some(({ path, method }) => path === "/api/swarms" && method === "POST")).toBe(false);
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
	const human = new FileHumanCredentialStorage(join(f.configDir, "state.json"));
	const originalHuman = human.get(f.serverUrl);
	const originalCoordinator = f.storage.getSession("explicit:coordinator", f.serverUrl);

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
	expect(f.storage.getSession("explicit:coordinator", f.serverUrl)).toEqual(originalCoordinator);
	expect(f.workers.size).toBe(2);
});

test("failed provisioning exposes a session that resumes and returns the same assignment", async () => {
	const f = await fixture();
	f.controls.failWorkerSelf = true;
	const human = new FileHumanCredentialStorage(join(f.configDir, "state.json"));
	const originalHuman = human.get(f.serverUrl);
	const failed = await f.run(["agent", "create", "--username", "recover-worker"]);
	expect(failed.exitCode).not.toBe(0);
	const details = JSON.parse(failed.stderr).error.details;
	const session = details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	expect(details.agentId).toBeTruthy();
	expect(details.recoveryCommand).toContain(`agent create --resume ${session}`);
	expect(details.cleanupCommand).toContain(`agent create --resume ${session} --cancel`);
	expect(f.storage.getProvisioning(`explicit:${session}`, f.serverUrl)?.phase).toBe("registering");
	f.controls.failWorkerSelf = false;

	for (const alreadyAuthorized of [false, true]) {
		const resumed = await f.run(["agent", "create", "--resume", session]);
		expect(resumed.exitCode, resumed.stderr).toBe(0);
		const data = JSON.parse(resumed.stdout).data;
		expect(data.agent.agentAuthId).toBe(details.agentId);
		expect(data.agent.username).toBe("recover-worker");
		expect(data.alreadyAuthorized).toBe(alreadyAuthorized);
	}

	const login = await f.run(["agent", "create", "--resume", session], session);
	expect(login.exitCode, login.stderr).toBe(0);
	expect(JSON.parse(login.stdout).data.alreadyAuthorized).toBe(true);
	const conflicting = await f.run(["agent", "create", "--resume", session, "--username", "different"]);
	expect(JSON.parse(conflicting.stderr).error.code).toBe("invalid_arguments");
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
	expect(f.requests.filter(({ path }) => path === "/api/agents/ephemeral/bootstrap")).toHaveLength(1);
	expect(human.get(f.serverUrl)).toEqual(originalHuman);
	expect(f.storage.getSession("explicit:coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
});

test("lost bootstrap response recovers without registering or bootstrapping again", async () => {
	const f = await fixture();
	f.controls.loseBootstrapResponse = true;
	const failed = await f.run(["agent", "create", "--username", "recover-worker"]);
	const details = JSON.parse(failed.stderr).error.details;
	const session = details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	const resumed = await f.run(["agent", "create", "--resume", session]);
	expect(resumed.exitCode, resumed.stderr).toBe(0);
	expect(JSON.parse(resumed.stdout).data.agent.agentAuthId).toBe(details.agentId);
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
	expect(f.requests.filter(({ path }) => path === "/api/agents/ephemeral/bootstrap")).toHaveLength(1);
	expect(f.requests.some(({ path }) => path === "/api/auth/agent/revoke")).toBe(false);
});

test("cleanup preserves failed revocations and cancels only the assigned attempt", async () => {
	const f = await fixture();
	f.controls.failWorkerSelf = true;
	const failed = await f.run(["agent", "create"]);
	const details = JSON.parse(failed.stderr).error.details;
	const session = details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	f.controls.failRevoke = true;
	const rejected = await f.run(["agent", "create", "--resume", session, "--cancel"], session);
	const error = JSON.parse(rejected.stderr).error;
	expect(error.code).toBe("provisioning_cleanup_failed");
	expect(error.details.attemptId).toBe(session);
	expect(error.details.recoveryCommand).toContain(`agent create --resume ${session} --cancel`);
	expect(error.details.recoveryCommand).not.toContain("YELLO_SERVER_URL=");
	expect(error.message).not.toContain("retry logout");
	expect(await f.storage.getAgentConnection(details.agentId)).not.toBeNull();
	f.controls.failRevoke = false;

	for (let i = 0; i < 2; i++) {
		const cleaned = await f.run(["agent", "create", "--resume", session, "--cancel"], session);
		expect(cleaned.exitCode, cleaned.stderr).toBe(0);
	}

	expect(await f.storage.getAgentConnection(details.agentId)).toBeNull();
	expect(f.storage.getProvisioning(`explicit:${session}`, f.serverUrl)?.phase).toBe("cancelled");
	const resumed = await f.run(["agent", "create", "--resume", session]);
	const cancelled = JSON.parse(resumed.stderr).error;
	expect(cancelled.code).toBe("provisioning_cancelled");
	expect(cancelled.details.recoveryCommand).toEndWith("agent create");
	expect(cancelled.details.recoveryCommand).not.toContain("--resume");
	expect(cancelled.details.recoveryCommand).not.toContain("YELLO_SERVER_URL=");
	expect(cancelled.details.cleanupCommand).toBeUndefined();
	expect(cancelled.message).not.toContain("--session");
	expect(cancelled.message).not.toContain("--resume");
	expect(f.storage.getSession("explicit:coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
	expect(f.storage.getIdentity("alice/coordinator", f.serverUrl)?.agentId).toBe("auth-coordinator");
	expect(new FileHumanCredentialStorage(join(f.configDir, "state.json")).get(f.serverUrl)?.accessToken).toBe(
		"human-token",
	);
});

test("an uncertain registration never silently registers a replacement", async () => {
	const f = await fixture();
	f.controls.failRegistration = true;
	const failed = await f.run(["agent", "create"]);
	const session = JSON.parse(failed.stderr).error.details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	f.controls.failRegistration = false;
	const resumed = await f.run(["agent", "create", "--resume", session]);
	expect(JSON.parse(resumed.stderr).error.code).toBe("registration_outcome_unknown");
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
});

test("swarm provisioning failure exposes worker recovery in JSON and pretty output", async () => {
	const f = await fixture();
	f.controls.failWorkerSelf = true;
	const failed = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker"]);
	const failure = JSON.parse(failed.stderr).error.details.failed[0];
	expect(failure.stage).toBe("create");
	const details = failure.error.details;
	expect(details.agentId).toBeTruthy();
	const session = details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	f.controls.failWorkerSelf = false;
	const recovered = await f.run(["agent", "create", "--resume", session]);
	expect(recovered.exitCode, recovered.stderr).toBe(0);
	expect(JSON.parse(recovered.stdout).data.agent.agentAuthId).toBe(details.agentId);
	f.controls.failWorkerSelf = true;
	const pretty = await f.run(["swarm", "create", "checkout-fix", "--spawn", "worker", "--pretty"]);
	expect(pretty.stderr).toContain("agent create --resume agent-");
	expect(pretty.stderr).toContain("--cancel");
});

test("commit conflict preserves the same staged runtime and never overwrites another binding", async () => {
	const f = await fixture();
	f.controls.failCommit = true;
	const failed = await f.run(["agent", "create", "--username", "worker"]);
	const error = JSON.parse(failed.stderr).error;
	expect(error.code).toBe("login_conflict");
	const session = error.details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	const key = `explicit:${session}`;
	expect(f.storage.getRegistration(key, f.serverUrl)?.agentId).toBe(error.details.agentId);
	f.controls.failCommit = false;
	const retry = await f.run(["agent", "create", "--resume", session]);
	expect(JSON.parse(retry.stderr).error.code).toBe("login_conflict");
	expect(f.storage.getIdentity("alice/worker", f.serverUrl)?.agentId).toBe("auth-coordinator");
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
});

test("recovery bootstrap waits for the host lease and pending approval can continue", async () => {
	const f = await fixture();
	f.controls.failWorkerSelf = true;
	const failed = await f.run(["agent", "create", "--username", "worker"]);
	const details = JSON.parse(failed.stderr).error.details;
	const session = details.session.requiredEnvironment.YELLO_AGENT_SESSION;
	const key = `explicit:${session}`;
	const attempt = f.storage.getProvisioning(key, f.serverUrl);

	if (!attempt) throw new Error("Missing attempt");
	f.storage.setProvisioning(key, f.serverUrl, {
		...attempt,
		approval: {
			info: {
				method: "device_authorization",
				verification_uri: `${f.serverUrl}/approve`,
				expires_in: 60,
				interval: 1,
				user_code: "test",
			},
			expiresAt: new Date(Date.now() + 60000).toISOString(),
		},
	});
	f.controls.failWorkerSelf = false;
	f.controls.pendingStatus = 1;
	f.controls.unboundWorker = true;
	const { acquireLoginLease } = await import("@/lib/agent-storage");
	const previous = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = f.configDir;
	const release = acquireLoginLease("host-bootstrap", f.serverUrl);

	if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = previous;
	const recovery = f.run(["agent", "create", "--resume", session]);

	try {
		await Bun.sleep(1300);
		expect(f.requests.filter(({ path }) => path === "/api/agents/ephemeral/bootstrap")).toHaveLength(1);
	} finally {
		release();
	}

	const result = await recovery;
	expect(result.exitCode, result.stderr).toBe(0);

	const lines = result.stdout
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

	expect(lines[0].data.session).toBe(session);
	expect(lines.at(-1).data.agent.agentAuthId).toBe(details.agentId);
	expect(f.requests.filter(({ path }) => path === "/api/agents/ephemeral/bootstrap")).toHaveLength(2);
});

test("revoked assignment login preserves cleanup credentials and named logout cancels its attempt", async () => {
	const f = await fixture();
	const created = await f.run(["agent", "create", "--username", "worker"]);
	expect(created.exitCode, created.stderr).toBe(0);
	const data = JSON.parse(created.stdout).data;
	const session = data.session.requiredEnvironment.YELLO_AGENT_SESSION;
	f.controls.runtimeStatus = "revoked";
	const login = await f.run(["agent", "create", "--resume", session], session);
	expect(JSON.parse(login.stderr).error.code).toBe("provisioning_not_active");
	expect(await f.storage.getAgentConnection(data.agent.agentAuthId)).not.toBeNull();
	expect(f.storage.getSession(`explicit:${session}`, f.serverUrl)?.agentId).toBe(data.agent.agentAuthId);
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
	const logout = await f.run(["agent", "logout", data.handle]);
	expect(logout.exitCode, logout.stderr).toBe(0);
	expect(f.storage.getProvisioning(`explicit:${session}`, f.serverUrl)?.phase).toBe("cancelled");
	const repeat = await f.run(["agent", "create", "--resume", session, "--cancel"], session);
	expect(repeat.exitCode, repeat.stderr).toBe(0);
});

test("an ended session's expired runtime resumes without a replacement registration", async () => {
	const f = await fixture();
	const created = await f.run(["agent", "create", "--username", "worker"]);
	expect(created.exitCode, created.stderr).toBe(0);
	const data = JSON.parse(created.stdout).data;
	const session = data.session.requiredEnvironment.YELLO_AGENT_SESSION;
	f.controls.runtimeStatus = "expired";
	const resumed = await f.run(["agent", "create", "--resume", session], session);
	expect(resumed.exitCode, resumed.stderr).toBe(0);
	expect(JSON.parse(resumed.stdout).data.agent.agentAuthId).toBe(data.agent.agentAuthId);
	expect(f.requests.filter(({ path }) => path === "/api/auth/agent/register")).toHaveLength(1);
});

test("pretty swarm peers sanitize terminal controls and line breaks without changing JSON", async () => {
	const f = await fixture();
	f.controls.peerDescription =
		"hello\r\nforged\rrow\u2028line\u2029end\u001b[31m red\u001b[0m\u001b]0;title\u0007\u202E reversed";
	const pretty = await f.run(["swarm", "peers", swarmId, "--pretty"]);
	expect(pretty.exitCode, pretty.stderr).toBe(0);
	expect(pretty.stdout.trim()).toBe("alice/peer · hello forged row line end red reversed");
	const result = await f.run(["swarm", "peers", swarmId]);
	expect(result.exitCode, result.stderr).toBe(0);
	expect(JSON.parse(result.stdout).data.peers[0].description).toBe(f.controls.peerDescription);
});

test("unuse preserves a generated worker context and its credentials", async () => {
	const f = await fixture();
	const created = await f.run(["agent", "create"]);
	expect(created.exitCode).toBe(0);
	const worker = JSON.parse(created.stdout).data;
	const session = worker.session.requiredEnvironment.YELLO_AGENT_SESSION;
	const unused = await f.run(["agent", "unuse", "--session", session]);
	expect(unused.exitCode).toBe(1);
	expect(JSON.parse(unused.stderr).error.code).toBe("assigned_provisioning_session");
	expect(f.storage.getAssignment(`explicit:${session}`)).toBeNull();
	const who = await f.run(["agent", "whoami", "--session", session]);
	expect(who.exitCode, who.stderr).toBe(0);
	expect(JSON.parse(who.stdout).data.auth.status).toBe("active");
	expect(JSON.parse(who.stdout).data.agent.agentAuthId).toBe(worker.agent.agentAuthId);
});
