import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FileAgentStorage } from "@/lib/agent-storage";
import { fakeCodexDesktop } from "@/lib/delivery/fixtures/fake-codex-desktop";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { readDirectorySharing, saveDirectorySharing } from "@/lib/directory-sharing";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { readSupervisor, supervisorIsLive, writeSupervisor } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { provisioningServer } from "./fixtures/provisioning-server";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { closeRegistration, readRegistration, registrationRequest } from "./registration";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

const entrypoint = resolve(import.meta.dir, "../../index.ts");

function fixture(sessionId = "one") {
	const directory = mkdtempSync(join(tmpdir(), "yello-hook-command-"));
	const api = provisioningServer();
	const native = fakeCodexServer(sessionId);
	const storage = new FileAgentStorage(join(directory, "state.json"));
	new FileHumanCredentialStorage(join(directory, "state.json")).set(api.origin, {
		accessToken: "test-only-human",
		tokenType: "Bearer",
		expiresAt: new Date(Date.now() + 60000).toISOString(),
	});
	cleanup.push(async () => {
		const registration = storage.getNativeAttachment(`codex:${sessionId}`)?.connection.registration;

		try {
			if (registration) await closeRegistration(readRegistration(registration));
		} catch {
			/* Already closed. */
		}

		if (registration) {
			const supervisor = readSupervisor(registration);

			if (supervisor && supervisorIsLive(supervisor)) {
				process.kill(supervisor.pid, "SIGTERM");
				const deadline = Date.now() + 6000;

				while (supervisorIsLive(supervisor) && Date.now() < deadline) await Bun.sleep(10);
			}
		}

		native.close();
		api.close();
		rmSync(directory, { recursive: true, force: true });
	});

	const run = async (
		options: { args?: string[]; input?: string; preload?: string; env?: Record<string, string>; cwd?: string } = {},
	) => {
		const child = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				...(options.preload ? ["--preload", options.preload] : []),
				entrypoint,
				...(options.args ?? ["hooks", "session-start", "--via", "codex", "--native-socket", native.path]),
			],
			{
				cwd: options.cwd,
				env: {
					...process.env,
					YELLO_SENTRY_DSN: "",
					HOME: directory,
					YELLO_CONFIG_DIR: directory,
					YELLO_SERVER_URL: api.origin,
					YELLO_NATIVE_REGISTRATION: "",
					CODEX_HOME: join(directory, "codex"),
					CLAUDE_CONFIG_DIR: join(directory, "claude"),
					CODEX_THREAD_ID: "parent",
					CLAUDE_CODE_SESSION_ID: "parent",
					YELLO_AGENT_SESSION: "parent",
					...options.env,
				},
				stdin: new Blob([
					options.input ??
						JSON.stringify({ hook_event_name: "SessionStart", session_id: sessionId, cwd: directory }),
				]),
				stdout: "pipe",
				stderr: "pipe",
			},
		);

		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);

		return { stdout, stderr, exitCode };
	};

	const expectReady = async (result: Awaited<ReturnType<typeof run>>) => {
		expect(result.exitCode, result.stderr).toBe(0);
		expect(context(result.stdout)).toContain("Yello session context.");
		const attachment = storage.getNativeAttachment(`codex:${sessionId}`);
		expect(attachment).not.toBeNull();

		if (!attachment) throw new Error("Missing native attachment");

		const status = await registrationRequest(
			readRegistration(attachment.connection.registration),
			"status",
			`codex:${sessionId}`,
		);

		expect(status.state).toBe("ready");
	};

	return { directory, api, native, storage, run, expectReady };
}

function context(stdout: string) {
	const output = JSON.parse(stdout);
	expect(Object.keys(output).filter((key) => key !== "systemMessage")).toEqual(["hookSpecificOutput"]);
	expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");

	return String(output.hookSpecificOutput.additionalContext);
}

function warning(stdout: string) {
	const output = JSON.parse(stdout);
	expect(context(stdout)).toBe("");
	expect(typeof output.systemMessage).toBe("string");

	return String(output.systemMessage);
}

async function claudeFixture() {
	const f = fixture();

	const env = {
		...process.env,
		HOME: f.directory,
		YELLO_CONFIG_DIR: f.directory,
		YELLO_SERVER_URL: f.api.origin,
		YELLO_SENTRY_DSN: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		YELLO_AGENT_SESSION: "",
		CLAUDE_PID: String(process.pid),
	};

	const client = new Client({ name: "startup-questions-test", version: "1" });
	cleanup.push(() => client.close());
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: ["--no-env-file", entrypoint, "hooks", "channel"],
			env,
			stderr: "pipe",
		}),
	);

	return {
		...f,
		run: (options: Parameters<typeof f.run>[0] = {}) =>
			f.run({
				...options,
				args: options.args ?? ["hooks", "session-start", "--via", "claude"],
				env: { CLAUDE_PID: String(process.pid), ...options.env },
			}),
	};
}

test.each(["codex", "claude"] as const)(
	"%s startup and resume inject fresh peers without changing sharing",
	async (via) => {
		const f = via === "codex" ? fixture() : await claudeFixture();
		const first = context((await f.run()).stdout);
		expect(first).toContain("alice/payments");
		expect(first).toContain("Investigating the payments integration");
		// Default credentials omit presence:read; discovery does not widen grants to fill it in.
		expect(first).toContain('"presence":"unknown"');
		f.api.state.peerDescription = "Finished payments; reviewing bank settlement";

		const resumed = context(
			(
				await f.run({
					input: JSON.stringify({
						hook_event_name: "SessionStart",
						session_id: "one",
						cwd: f.directory,
						source: "resume",
					}),
				})
			).stdout,
		);

		expect(resumed).toContain("Finished payments; reviewing bank settlement");
		expect(resumed).not.toContain("Investigating the payments integration");
		expect(f.api.state.registrations).toBe(1);
		expect(f.api.state.sharingUpdates).toEqual([]);
		expect(f.api.state.capabilityRequests).toEqual([]);
		expect(f.api.requests).not.toContain("/api/presence/snapshots");
		f.api.state.failPeerDiscovery = true;
		const unavailable = context((await f.run()).stdout);
		expect(unavailable).toContain('"status":"unavailable"');
		expect(unavailable).not.toContain("alice/payments");
		expect(f.storage.getStartup(`${via}:one`)?.failure).toBeUndefined();
	},
);

test("changing the selected identity during peer discovery discards the old briefing", async () => {
	const f = fixture();
	f.api.state.beforePeerProfile = () => {
		const assignment = f.storage.getAssignment("codex:one");

		if (!assignment) throw new Error("Missing test assignment");
		f.storage.clearAssignment("codex:one", assignment.revision);
	};

	const result = await f.run();
	expect(context(result.stdout)).toBe("");
	expect(f.storage.getAssignment("codex:one")?.cleared).toBe(true);
	expect(result.stdout).not.toContain("alice/payments");
});

test.each(["private", "public", "organization"] as const)(
	"startup applies %s from hook cwd and preserves live permissions across resume",
	async (visibility) => {
		const f = fixture();
		const sharing = { visibility, organizationId: visibility === "organization" ? crypto.randomUUID() : null };

		if (sharing.organizationId) f.api.state.organizations.push({ id: sharing.organizationId, name: "Payments" });
		saveDirectorySharing(f.directory, sharing);
		const first = await f.run();
		expect(first.exitCode).toBe(0);
		expect(context(first.stdout)).toContain(`Agent visibility: ${visibility}`);
		expect(first.stdout).not.toContain("No folder sharing default");
		expect(f.api.state.bootstrapInputs).toHaveLength(1);
		expect(f.api.state.bootstrapInputs[0]).toMatchObject(sharing);
		expect(f.storage.getStartup("codex:one")?.directory?.sharing).toEqual(sharing);
		const revision = f.storage.getAssignment("codex:one")?.revision;
		f.api.state.sharing = { visibility: "private", organizationId: null };
		saveDirectorySharing(f.directory, { visibility: "public", organizationId: null });
		expect(context((await f.run()).stdout)).toContain("Agent visibility: private");
		expect(f.api.state.bootstrapInputs).toHaveLength(1);
		expect(f.storage.getAssignment("codex:one")?.revision).toBe(revision);
	},
);

test("missing config starts public until an explicit change, and only an explicit save changes future defaults", async () => {
	const f = fixture();
	const first = await f.run();
	await f.expectReady(first);
	expect(first.stdout).not.toMatch(/No folder sharing default|native question tool|delivery status/);
	expect(f.api.state.bootstrapInputs[0]).toMatchObject({ visibility: "public", organizationId: null });
	expect(f.api.state.sharing.visibility).toBe("public");
	expect(readDirectorySharing(f.directory).sharing).toBeNull();
	expect((await f.run()).stdout).not.toContain("No folder sharing default");
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const changed = await f.run({ args: ["agent", "visibility", "--visibility", "private", "--no-pretty"], env });
	expect(changed.exitCode, changed.stderr).toBe(0);
	const data = JSON.parse(changed.stdout).data;
	expect(data.agent).toMatchObject({ kind: "ephemeral", visibility: "private" });
	expect(data.directoryDefault.question).toContain("all new chats");
	expect(data.directoryDefault.saveCommand).toContain(f.directory);
	expect(data.directoryDefault.saveCommand).toContain(entrypoint);
	expect(readDirectorySharing(f.directory).sharing).toBeNull();

	const saved = await f.run({
		args: ["agent", "defaults", "--directory", f.directory, "--visibility", "private", "--no-pretty"],
		env,
	});

	expect(saved.exitCode).toBe(0);
	expect(readDirectorySharing(f.directory).sharing).toEqual({ visibility: "private", organizationId: null });
	const repeated = await f.run({ args: ["agent", "visibility", "--visibility", "private", "--no-pretty"], env });
	expect(JSON.parse(repeated.stdout).data.directoryDefault).toBeNull();
	const makePublic = await f.run({ args: ["agent", "visibility", "--visibility", "public", "--no-pretty"], env });
	expect(makePublic.exitCode, makePublic.stderr).toBe(0);
	expect(f.api.state.capabilityRequests).toEqual([["profile:publish"]]);
	expect(JSON.parse(makePublic.stdout).data.directoryDefault).not.toBeNull();
	expect(readDirectorySharing(f.directory).sharing?.visibility).toBe("private");
});

test("Codex startup, resume, and compaction leave persistent delivery setup unoffered", async () => {
	const f = fixture();
	f.api.state.profileKind = "persistent";
	const target = { contextKey: "codex:one", serverUrl: f.api.origin, profileId: "profile-hook" };

	for (const source of ["startup", "resume", "compact"]) {
		const result = await f.run({
			input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "one", cwd: f.directory, source }),
		});

		await f.expectReady(result);
		expect(context(result.stdout)).not.toMatch(/delivery status|native question tool|All chats|initializing/);
		expect(JSON.parse(result.stdout).systemMessage).toBeUndefined();
		expect(f.storage.getDeliveryPreference(target)).toMatchObject({
			selection: { mode: "unconfigured" },
			questionOffered: false,
		});
	}

	expect(f.api.state.registrations).toBe(1);
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };

	const selected = await f.run({
		args: ["agent", "use", f.storage.getAssignment("codex:one")!.handle, "--no-pretty"],
		env: { ...env, YELLO_CODEX_NATIVE_SOCKET: f.native.path },
	});

	expect(selected.exitCode, selected.stderr).toBe(0);
	expect(JSON.parse(selected.stdout).data.delivery.choices).toEqual(["All chats", "Specific peers", "Not now"]);
	expect(f.storage.getDeliveryPreference(target)?.questionOffered).toBe(true);
});

test("a failed post-bind verification preserves the persistent delivery question for retry", async () => {
	const f = await claudeFixture();
	const preload = join(f.directory, "post-bind-fault.ts");
	writeFileSync(
		preload,
		`import { YelloApi } from ${JSON.stringify(resolve(import.meta.dir, "../api.ts"))};
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
import { CliError } from ${JSON.stringify(resolve(import.meta.dir, "../json-output.ts"))};
const self = YelloApi.prototype.self;
YelloApi.prototype.self = async function (...args) {
 const profile = await self.apply(this, args);
 if (process.env.TEST_FAIL_POST_BIND === "1" && new FileAgentStorage().getNativeAttachment("claude:one"))
  throw new CliError("Temporary verification failure", "unavailable", 503);
 return { ...profile, kind: "persistent" };
};`,
	);
	const failed = await f.run({ preload, env: { TEST_FAIL_POST_BIND: "1" } });
	expect(context(failed.stdout)).toContain("needs_action");
	expect(failed.stdout).not.toContain("All chats, Specific peers, or Not now");
	const target = { contextKey: "claude:one", serverUrl: f.api.origin, profileId: "profile-hook" };
	expect(f.storage.getDeliveryPreference(target)).toMatchObject({ questionOffered: false });
	// Claude owns its channel independently; a failed hook leaves it available for retry.
	const registration = f.storage.getNativeAttachment("claude:one")!.connection.registration;
	expect(existsSync(registration)).toBe(true);
	const retried = await f.run({ preload });
	expect(context(retried.stdout)).toContain("All chats, Specific peers, or Not now");
	const preference = f.storage.getDeliveryPreference(target)!;
	expect(preference.questionOffered).toBe(true);
	expect(retried.stdout).toContain(preference.revision);
	expect((await f.run({ preload })).stdout).not.toContain("All chats, Specific peers, or Not now");
});

test.each(["revision", "write"])(
	"a %s failure while offering the delivery question preserves it for retry",
	async (fault) => {
		const f = await claudeFixture();
		const preload = join(f.directory, "question-commit-fault.ts");
		writeFileSync(
			preload,
			`import { YelloApi } from ${JSON.stringify(resolve(import.meta.dir, "../api.ts"))};
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
import { CliError } from ${JSON.stringify(resolve(import.meta.dir, "../json-output.ts"))};
const target = { contextKey: "claude:one", serverUrl: process.env.YELLO_SERVER_URL, profileId: "profile-hook" };
const self = YelloApi.prototype.self;
YelloApi.prototype.self = async function (...args) {
 const profile = await self.apply(this, args);
 const storage = new FileAgentStorage();
 if (process.env.TEST_QUESTION_FAULT === "revision" && storage.getNativeAttachment(target.contextKey)) {
  const preference = storage.getDeliveryPreference(target);
  storage.updateDeliveryPreference(target, storage.getAssignment(target.contextKey).revision, preference.revision,
   { selection: { mode: "all" }, paused: false, questionOffered: true });
 }
 return { ...profile, kind: "persistent" };
};
const update = FileAgentStorage.prototype.update;
FileAgentStorage.prototype.update = function (change) {
 return update.call(this, state => {
  const next = change(state);
  if (process.env.TEST_QUESTION_FAULT === "write" && Object.entries(next.deliveryPreferences).some(([key, value]) =>
   value.questionOffered && !state.deliveryPreferences[key]?.questionOffered))
   throw new CliError("Injected credential write failure", "credential_store_busy");
  return next;
 });
};`,
		);
		const failed = await f.run({ preload, env: { TEST_QUESTION_FAULT: fault } });
		expect(context(failed.stdout)).toContain("needs_action");
		expect(failed.stdout).not.toContain("All chats, Specific peers, or Not now");
		const target = { contextKey: "claude:one", serverUrl: f.api.origin, profileId: "profile-hook" };
		expect(f.storage.getDeliveryPreference(target)).toMatchObject({
			questionOffered: fault === "revision",
			selection: { mode: fault === "revision" ? "all" : "unconfigured" },
		});
		const registration = f.storage.getNativeAttachment("claude:one")!.connection.registration;
		expect(existsSync(registration)).toBe(true);
		const retried = await f.run({ preload });
		// A folder without a saved default gets no sharing question, only the agent's actual visibility.
		expect(context(retried.stdout)).toContain("Its Yello agent visibility is public.");
		expect(context(retried.stdout)).not.toMatch(/No folder sharing default|setup question/);

		if (fault === "write") expect(retried.stdout).toContain("All chats, Specific peers, or Not now");
		else expect(retried.stdout).not.toContain("All chats, Specific peers, or Not now");
		const startup = f.storage.getStartup("claude:one");
		expect(startup?.assignmentRevision).toBe(f.storage.getAssignment("claude:one")?.revision);
		const preference = f.storage.getDeliveryPreference(target)!;
		expect(preference.questionOffered).toBe(true);

		if (fault === "write") expect(retried.stdout).toContain(preference.revision);
		const resumed = await f.run({ preload });
		expect(resumed.stdout).not.toContain("All chats, Specific peers, or Not now");
	},
);

test("the sharing snapshot survives a failed preflight and config edits before recovery", async () => {
	const f = fixture();
	saveDirectorySharing(f.directory, { visibility: "private", organizationId: null });
	f.api.state.failPreflight = true;
	expect(warning((await f.run()).stdout)).toContain("needs_action");
	saveDirectorySharing(f.directory, { visibility: "public", organizationId: null });
	f.api.state.failPreflight = false;
	expect(context((await f.run()).stdout)).toContain("Agent visibility: private");
	expect(f.api.state.registrations).toBe(1);
	expect(f.api.state.bootstrapInputs[0]?.visibility).toBe("private");
});

test("visibility-only changes preserve organization scope and offer that scope as the folder default", async () => {
	const f = fixture();
	const organizationId = crypto.randomUUID();
	f.api.state.organizations.push({ id: organizationId, name: "Payments" });
	saveDirectorySharing(f.directory, { visibility: "organization", organizationId });
	await f.run();
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };

	for (const visibility of ["public", "private"]) {
		const result = await f.run({ args: ["agent", "visibility", "--visibility", visibility, "--no-pretty"], env });
		expect(result.exitCode, result.stderr).toBe(0);
		const data = JSON.parse(result.stdout).data;
		expect(data.agent).toMatchObject({ visibility, organizationId, kind: "ephemeral" });
		expect(data.directoryDefault.saveCommand).toContain(`--organization ${organizationId}`);
	}

	expect(f.api.state.capabilityRequests).toEqual([["profile:publish"]]);
	expect(f.api.requests).not.toContain("/api/agents/profile-hook");
	expect(f.api.state.sharingUpdates).toEqual([{ visibility: "public" }, { visibility: "private" }]);
	expect(readDirectorySharing(f.directory).sharing).toEqual({ visibility: "organization", organizationId });
});

test("malformed directory config creates no runtime or saved startup attempt", async () => {
	const f = fixture();
	mkdirSync(join(f.directory, ".yello"));
	writeFileSync(join(f.directory, ".yello", "config.json"), '{"agent":{"visibility":"organization"}}');
	expect(warning((await f.run()).stdout)).toContain("Fix this directory's .yello/config.json");
	expect(f.api.state.registrations).toBe(0);
	expect(f.storage.getStartup("codex:one")).toBeNull();
});

test("a folder default for an organization the owner left registers no runtime", async () => {
	const f = fixture();
	saveDirectorySharing(f.directory, { visibility: "organization", organizationId: crypto.randomUUID() });
	const result = await f.run();
	expect(warning(result.stdout)).toContain("Startup failure: organization_not_found");
	expect(f.api.state.registrations).toBe(0);
	expect(f.api.state.bootstrapInputs).toHaveLength(0);
});

test("malformed input and selector flags fail before any registration or assignment", async () => {
	const f = fixture();
	const original = readFileSync(f.storage.file, "utf8");

	for (const options of [
		{ input: "{}" },
		{ input: "{}{}" },
		{ input: "x".repeat(65537) },
		{ args: ["hooks", "session-start", "--via", "codex", "--as", "alice/one"] },
		{ args: ["hooks", "session-start", "--via", "claude", "--pretty"] },
	]) {
		const result = await f.run(options);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.length).toBeGreaterThan(0);
	}

	expect(f.api.requests).toEqual([]);
	expect(readFileSync(f.storage.file, "utf8")).toBe(original);
});

test("an unregistered attempt can be cancelled without remote revocation", async () => {
	const f = fixture();
	f.api.state.failPreflight = true;
	await f.run();
	const record = f.storage.getStartup("codex:one")!;

	const cancelled = await f.run({
		args: ["agent", "create", "--resume", record.attemptId, "--cancel", "--no-pretty"],
	});

	expect(cancelled.exitCode, cancelled.stderr).toBe(0);
	expect(f.storage.getProvisioning(`explicit:${record.attemptId}`, f.api.origin)?.phase).toBe("cancelled");
	expect(f.api.state.registrations).toBe(0);
	expect(f.api.requests).not.toContain("/api/auth/agent/revoke");
});

test("a rate-limited registration is retried by the next hook instead of becoming uncertain", async () => {
	const f = fixture();
	f.api.state.registrationRateLimit = true;
	const failed = await f.run();
	expect(warning(failed.stdout)).toContain("Startup failure: registration_rate_limited");
	expect(failed.stdout).not.toContain("registration_outcome_unknown");
	const record = f.storage.getStartup("codex:one");
	const key = `explicit:${record?.attemptId}`;
	expect(f.storage.getProvisioning(key, f.api.origin)?.phase).toBe("ready");
	expect(f.storage.getAssignment("codex:one")).toBeNull();
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const status = await f.run({ args: ["agent", "status", "--no-pretty"], env });

	expect(JSON.parse(status.stdout).data.startup).toMatchObject({
		provisioningPhase: "ready",
		failure: { code: "registration_rate_limited", status: 429 },
	});
	const retry = await f.run({ args: ["agent", "create", "--resume", record!.attemptId, "--no-pretty"] });
	expect(JSON.parse(retry.stderr).error.code).toBe("registration_rate_limited");
	f.api.state.registrationRateLimit = false;
	await f.expectReady(await f.run());
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(record?.attemptId);
	expect(f.storage.getProvisioning(key, f.api.origin)?.phase).toBe("complete");
	expect(f.api.state.registrations).toBe(3);
});

test("a rate-limited registration can be cancelled without remote revocation", async () => {
	const f = fixture();
	f.api.state.registrationRateLimit = true;
	await f.run();
	const record = f.storage.getStartup("codex:one")!;

	const cancelled = await f.run({
		args: ["agent", "create", "--resume", record.attemptId, "--cancel", "--no-pretty"],
	});

	expect(cancelled.exitCode, cancelled.stderr).toBe(0);
	expect(f.storage.getProvisioning(`explicit:${record.attemptId}`, f.api.origin)?.phase).toBe("cancelled");
	expect(f.api.state.registrations).toBe(1);
	expect(f.api.requests).not.toContain("/api/auth/agent/revoke");
});

test("uncertain registration is never repeated and server error content stays out of hook output", async () => {
	const f = fixture();
	f.api.state.failRegistration = true;

	for (let attempt = 0; attempt < 2; attempt++) {
		const result = await f.run();
		expect(result.exitCode).toBe(0);
		expect(result.stderr).toBe("");
		expect(warning(result.stdout)).toContain("needs_action");
		expect(warning(result.stdout)).toContain("Startup failure: registration_outcome_unknown");
		expect(result.stdout).not.toContain("SECRET-MUST-NOT-REACH-HOOK");
	}

	expect(f.api.state.registrations).toBe(1);
	const record = f.storage.getStartup("codex:one");
	expect(f.storage.getProvisioning(`explicit:${record?.attemptId}`, f.api.origin)?.phase).toBe("registering");
	expect(f.storage.getAssignment("codex:one")).toBeNull();
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const requests = f.api.requests.length;
	const status = await f.run({ args: ["agent", "status", "--no-pretty"], env });
	expect(JSON.parse(status.stdout).data).toMatchObject({
		state: "unassigned",
		startup: {
			attemptId: record?.attemptId,
			phase: "reserved",
			provisioningPhase: "registering",
			failure: { code: "registration_outcome_unknown" },
		},
	});
	const delivery = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
	expect(JSON.parse(delivery.stderr).error).toMatchObject({
		code: "session_unassigned",
		details: { startup: { attemptId: record?.attemptId, failure: { code: "registration_outcome_unknown" } } },
	});
	expect(f.api.requests.length).toBe(requests);
});

test("native startup ignores obsolete bindings and credential files, then reuses its selection", async () => {
	const sessionId = `current-${crypto.randomUUID()}`;
	const f = fixture(sessionId);
	const contextKey = `codex:${sessionId}`;
	f.storage.setSession(contextKey, "unused-runtime", f.api.origin);
	f.storage.setSession(contextKey, "unused-other-runtime", "https://other.example");
	mkdirSync(join(f.directory, "agent-auth"));
	writeFileSync(join(f.directory, "session.json"), "{}");
	const env = { CODEX_THREAD_ID: sessionId, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const before = await f.run({ args: ["agent", "status", "--no-pretty"], env });
	expect(JSON.parse(before.stdout).data).toMatchObject({ state: "unassigned", startup: null, provisioning: null });
	const whoami = await f.run({ args: ["agent", "whoami", "--no-pretty"], env });
	expect(JSON.parse(whoami.stderr).error.code).toBe("session_unassigned");
	expect(whoami.stderr).not.toContain("legacy");
	await f.expectReady(await f.run());
	const assignment = f.storage.getAssignment(contextKey);
	expect(assignment).not.toBeNull();
	await f.expectReady(await f.run());
	expect(f.storage.getAssignment(contextKey)).toEqual(assignment);
	expect(f.api.state.registrations).toBe(1);
});

test("delivery distinguishes a selected identity without a connector from an identity mismatch", async () => {
	const sessionId = `unattached-${crypto.randomUUID()}`;
	const f = fixture(sessionId);
	f.native.close();
	expect(warning((await f.run()).stdout)).toContain("Startup failure: codex_daemon_required");
	const env = { CODEX_THREAD_ID: sessionId, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const status = await f.run({ args: ["agent", "status", "--no-pretty"], env });
	expect(JSON.parse(status.stdout).data).toMatchObject({
		state: "selected",
		startup: { phase: "selected", failure: { code: "codex_daemon_required" } },
	});
	const delivery = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
	expect(JSON.parse(delivery.stdout).data).toMatchObject({
		state: "needs_action",
		connection: "disconnected",
		warnings: [{ code: "codex_daemon_required" }],
	});
	const handle = f.storage.getAssignment(`codex:${sessionId}`)!.handle;

	const unassigned = await f.run({
		args: ["--as", handle, "delivery", "status", "--no-pretty"],
		env: { ...env, CODEX_THREAD_ID: `other-${sessionId}` },
	});

	expect(JSON.parse(unassigned.stderr).error.code).toBe("session_unassigned");
	expect(f.api.state.registrations).toBe(1);
});

test("failed bootstrap resumes the exact runtime and verifies the already committed profile", async () => {
	const f = fixture();
	f.api.state.failBootstrap = true;
	expect(warning((await f.run()).stdout)).toContain("needs_action");
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	expect(f.storage.getStartup("codex:one")?.failure).toEqual({ code: "http_503", status: 503 });
	f.api.state.failBootstrap = false;
	await f.expectReady(await f.run());
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.storage.getStartup("codex:one")?.failure).toBeUndefined();
	expect(f.api.state.registrations).toBe(1);
	const before = f.storage.getAssignment("codex:one")?.revision;
	await f.expectReady(await f.run());
	expect(f.storage.getAssignment("codex:one")?.revision).toBe(before);
	// The failed bootstrap never reached the host; the surviving connector serves both later runs.
	expect(f.native.requests.filter(({ method }) => method === "initialize")).toHaveLength(1);
});

test.each(["commitRegistration", "assignSession"])("crash before %s preserves the recovery attempt", async (method) => {
	const f = fixture();
	const preload = join(f.directory, "fault.ts");
	writeFileSync(
		preload,
		`import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))}; FileAgentStorage.prototype[${JSON.stringify(method)}] = () => { throw new Error("injected persistent transition failure"); };`,
	);
	expect(warning((await f.run({ preload })).stdout)).toContain("needs_action");
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	await f.expectReady(await f.run());
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.api.state.registrations).toBe(1);
});

test("a concurrent unuse during bootstrap wins and the attempt remains available", async () => {
	const f = fixture();
	f.api.state.afterBootstrap = () => {
		f.storage.clearAssignment("codex:one", null);
	};

	const result = await f.run();
	expect(context(result.stdout)).toBe("");
	expect(f.storage.getAssignment("codex:one")?.cleared).toBe(true);
	expect(f.api.state.registrations).toBe(1);
	expect(context((await f.run()).stdout)).toBe("");
	expect(f.api.state.registrations).toBe(1);
});

test("revoked credentials never cause automatic replacement and unexpected approval is noninteractive", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	f.api.state.profileStatus = 403;
	expect(warning((await f.run()).stdout)).toContain("needs_action");
	expect(f.api.state.registrations).toBe(1);
	const pending = fixture("pending");
	pending.api.state.pending = true;
	const result = await pending.run();
	expect(warning(result.stdout)).toContain("needs_action");
	expect(result.stdout).not.toContain("test-only");
	expect(result.stderr).toBe("");
	expect(pending.api.state.registrations).toBe(1);
});

test("the command deadline cancels an outstanding request before provisioning", async () => {
	const f = fixture();
	f.api.state.delaySession = true;
	const preload = join(f.directory, "deadline.ts");
	writeFileSync(
		preload,
		`const timeout = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = (ms) => timeout(ms === 30000 ? 1000 : ms);`,
	);
	const started = performance.now();
	const result = await f.run({ preload });
	expect(result.exitCode).toBe(0);
	expect(warning(result.stdout)).toContain("timed out");
	expect(performance.now() - started).toBeLessThan(5000);
	expect(f.api.requests).toContain("/api/auth/get-session");
	expect(f.api.state.registrations).toBe(0);
	expect(f.storage.getAssignment("codex:one")).toBeNull();
});

test("a killed startup owner is reclaimed immediately and resumes its reserved attempt", async () => {
	const f = fixture();
	const preload = join(f.directory, "killed.ts");
	writeFileSync(
		preload,
		`import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
const original = FileAgentStorage.prototype.reserveStartup;
FileAgentStorage.prototype.reserveStartup = function(...args) { const reserved = original.apply(this, args); process.kill(process.pid, "SIGKILL"); return reserved; };`,
	);
	const killed = await f.run({ preload });
	expect(killed.exitCode).not.toBe(0);
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	expect(attemptId).toBeDefined();
	const resumed = await f.run();
	await f.expectReady(resumed);
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.api.state.registrations).toBe(1);
});

test("credential replacement while bind completes cannot report ready", async () => {
	const f = fixture();
	const preload = join(f.directory, "replace-on-bind.ts");
	writeFileSync(
		preload,
		`import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { claudeRegistrationPath, claudeHostRecordPath, writeClaudeHostRecord } from "./native-paths";
import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
const original = globalThis.fetch;
globalThis.fetch = async (...args) => {
 const response = await original(...args);
 if (String(args[0]) === "http://localhost/bind") {
  const storage = new FileAgentStorage(); const record = storage.getStartup("codex:one");
  storage.setIdentity(record.identity.handle, record.identity.agentId, record.serverUrl, { profileId: record.identity.profileId });
 }
 return response;
};`,
	);
	const result = await f.run({ preload });
	expect(warning(result.stdout)).toContain("needs_action");
	expect(context(result.stdout)).not.toContain("Yello: ready");
	expect(f.api.state.registrations).toBe(1);
});

test.each([true, false])(
	"a crashed Codex connector recovers with session resume=%s",
	async (resume) => {
		const f = fixture();
		await f.expectReady(await f.run());
		const key = "codex:one";
		const attachment = f.storage.getNativeAttachment(key);

		if (!attachment) throw new Error("missing attachment");
		const path = attachment.connection.registration;
		const previous = readRegistration(path);
		const owner = readdirSync(`${path}.lock`)[0];
		const pid = Number(/^owner-(\d+)-/.exec(owner ?? "")?.[1]);

		if (!Number.isInteger(pid) || pid <= 1) throw new Error("missing connector owner");
		process.kill(pid, "SIGKILL");
		const deadline = Date.now() + 5000;

		while (true) {
			try {
				process.kill(pid, 0);
			} catch {
				break;
			}

			if (Date.now() >= deadline) throw new Error("connector did not exit");
			await Bun.sleep(10);
		}

		if (resume) await f.expectReady(await f.run());
		const recovered = Date.now() + 10000;

		while (f.storage.getNativeAttachment(key)?.connection.generation === previous.generation) {
			if (Date.now() > recovered) throw new Error("Supervisor did not reattach the saved identity");
			await Bun.sleep(25);
		}

		const replacement = readRegistration(path);
		expect(replacement.generation).not.toBe(previous.generation);
		expect(f.storage.getNativeAttachment(key)?.identity).toMatchObject({
			agentId: attachment.identity.agentId,
			profileId: attachment.identity.profileId,
			handle: attachment.identity.handle,
			assignmentRevision: attachment.identity.assignmentRevision,
		});
		expect(f.api.state.registrations).toBe(1);
		// Repeated startup reuses the live replacement instead of spawning another owner.
		await f.expectReady(await f.run());
		expect(readRegistration(path).generation).toBe(replacement.generation);
		expect(f.native.requests.some(({ method }) => method === "thread/resume")).toBe(false);
	},
	45000,
);

test.each(["recover", "close", "session-change"])(
	"Claude reconnect retries a failed self-bind: %s",
	async (outcome) => {
		const f = fixture();
		await f.run({ args: ["hooks", "session-start", "--via", "claude"], env: { CLAUDE_PID: "4242" } });
		const assignment = f.storage.getAssignment("claude:one");
		expect(assignment).not.toBeNull();

		const values = {
			HOME: f.directory,
			YELLO_CONFIG_DIR: f.directory,
			YELLO_SERVER_URL: f.api.origin,
			CLAUDE_CODE_SESSION_ID: "one",
		};

		const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
		Object.assign(process.env, values);
		cleanup.push(() => {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		});
		f.api.state.profileStatus = 503;
		const before = f.api.requests.filter((path) => path === "/api/agents/self").length;
		const path = claudeRegistrationPath(4242);
		const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "reconnect-test", version: "1" });

		const running = runConnector(
			{ via: "claude", serverUrl: f.api.origin, registration: path, hostPid: 4242 },
			serverTransport,
		);

		cleanup.push(async () => {
			if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
			await client.close();
			await running;
		});
		const deadline = Date.now() + 8000;

		while (!existsSync(path)) {
			if (Date.now() > deadline) throw new Error("Channel did not register");
			await Bun.sleep(10);
		}

		await client.connect(clientTransport);

		while (f.api.requests.filter((p) => p === "/api/agents/self").length === before) {
			if (Date.now() > deadline) throw new Error("Self-bind never attempted");
			await Bun.sleep(10);
		}

		await Bun.sleep(100);
		expect(readRegistration(path).contextKey).toBeNull();
		f.api.state.profileStatus = 200;

		if (outcome === "close") {
			await client.close();
			await running;
		} else if (outcome === "session-change") {
			writeClaudeHostRecord(claudeHostRecordPath(4242), "claude:new-session");
		}

		if (outcome === "recover") {
			while (readRegistration(path).contextKey !== "claude:one") {
				if (Date.now() > deadline) throw new Error("Self-bind did not retry");
				await Bun.sleep(25);
			}

			expect(f.storage.getNativeAttachment("claude:one")?.assignmentRevision).toBe(assignment?.revision);
		} else {
			const count = f.api.requests.filter((p) => p === "/api/agents/self").length;
			await Bun.sleep(1500);
			expect(f.api.requests.filter((p) => p === "/api/agents/self").length).toBe(count);
		}

		expect(f.storage.getAssignment("claude:one")).toEqual(assignment);
		expect(f.api.state.registrations).toBe(1);
	},
	20000,
);

test.each(["unuse", "unloaded"])(
	"Codex recovery stops when the destination becomes %s",
	async (change) => {
		const f = fixture();
		await f.expectReady(await f.run());
		const key = "codex:one";
		const attachment = f.storage.getNativeAttachment(key);

		if (!attachment) throw new Error("missing attachment");
		const path = attachment.connection.registration;
		const registration = readRegistration(path);

		if (!registration.connectorPid) throw new Error("missing worker PID");
		process.kill(registration.connectorPid, "SIGKILL");

		if (change === "unuse") f.storage.clearAssignment(key, attachment.assignmentRevision);
		else f.native.state.thread.status = { type: "notLoaded" };
		const deadline = Date.now() + 40000;

		while (readSupervisor(path)?.state !== "needs_action") {
			if (Date.now() > deadline) throw new Error("Supervisor kept recovering an invalid destination");
			await Bun.sleep(25);
		}

		expect(f.storage.getNativeAttachment(key)?.connection.generation).toBe(registration.generation);
		expect(f.native.requests.some(({ method }) => method === "thread/resume")).toBe(false);
	},
	45000,
);

test("closing a Codex connector intentionally also stops its supervisor", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	const supervisor = readSupervisor(path);

	if (!supervisor) throw new Error("missing supervisor");
	await closeRegistration(readRegistration(path)).catch(() => {});
	const deadline = Date.now() + 10000;

	while (supervisorIsLive(supervisor)) {
		if (Date.now() > deadline) throw new Error("Supervisor survived an intentional close");
		await Bun.sleep(25);
	}

	expect(existsSync(path)).toBe(false);
	expect(readSupervisor(path)).toBeUndefined();
});

test("a killed Codex supervisor does not leave its worker running", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	const supervisor = readSupervisor(path);

	if (!supervisor) throw new Error("missing supervisor");
	process.kill(supervisor.pid, "SIGKILL");
	const deadline = Date.now() + 10000;

	while (existsSync(path)) {
		if (Date.now() > deadline) throw new Error("Worker outlived its supervisor");
		await Bun.sleep(25);
	}

	expect(supervisorIsLive(supervisor)).toBe(false);
});

test.each(["app-server", "desktop-ipc"])(
	"session initialization recovers %s after both supervisor and worker are killed",
	async (transport) => {
		const f = fixture();
		const codexHome = join(f.directory, "codex");
		const env = { CODEX_HOME: codexHome };
		const endpoint = transport === "app-server" ? ["--native-socket", f.native.path] : [];

		if (transport === "desktop-ipc") {
			mkdirSync(join(codexHome, "ipc"), { recursive: true });
			const desktop = await fakeCodexDesktop("one", join(codexHome, "ipc", "ipc.sock"));
			cleanup.push(() => desktop.close());
		}

		await f.expectReady(await f.run({ args: ["hooks", "session-start", "--via", "codex", ...endpoint], env }));
		const attachment = f.storage.getNativeAttachment("codex:one");

		if (!attachment) throw new Error("missing attachment");
		const path = attachment.connection.registration;
		const registration = readRegistration(path);
		const supervisor = readSupervisor(path);

		if (!supervisor || !registration.connectorPid) throw new Error("missing supervisor or worker");
		// Freeze the worker so it cannot clean up its registration when its supervisor dies.
		process.kill(registration.connectorPid, "SIGSTOP");
		process.kill(supervisor.pid, "SIGKILL");
		process.kill(registration.connectorPid, "SIGKILL");
		const deadline = Date.now() + 5000;

		while (supervisorIsLive(supervisor) || supervisorIsLive({ ...supervisor, pid: registration.connectorPid })) {
			if (Date.now() > deadline) throw new Error("Supervisor or worker did not exit");
			await Bun.sleep(10);
		}

		expect(readRegistration(path).generation).toBe(registration.generation);

		const recovered = await f.run({
			args: ["hooks", "session-start", "--via", "codex", ...endpoint],
			env,
		});

		await f.expectReady(recovered);
		const replacement = readRegistration(path);
		expect(replacement.generation).not.toBe(registration.generation);
		expect(replacement.nativeSocket).toBe(registration.nativeSocket);
		expect(replacement.desktopSocket).toBe(registration.desktopSocket);
		// Reattachment refreshes the cached profile timestamp while preserving the selected identity.
		expect(f.storage.getNativeAttachment("codex:one")?.identity).toMatchObject({
			...attachment.identity,
			updatedAt: expect.any(String),
		});
		expect(f.storage.getAssignment("codex:one")?.revision).toBe(attachment.assignmentRevision);
		const replacementSupervisor = readSupervisor(path);

		if (!replacementSupervisor) throw new Error("missing replacement supervisor");
		expect(replacementSupervisor.pid).not.toBe(supervisor.pid);
		expect(supervisorIsLive(replacementSupervisor)).toBe(true);
		expect(f.api.state.registrations).toBe(1);
		expect(f.native.requests.some(({ method }) => method === "thread/resume")).toBe(false);
	},
	20000,
);

test("delivery status remains local while Codex reattachment waits for the server", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	const registration = readRegistration(path);

	if (!registration.connectorPid) throw new Error("missing worker PID");
	f.api.state.profileStatus = 503;
	process.kill(registration.connectorPid, "SIGKILL");
	const deadline = Date.now() + 10000;

	while (readSupervisor(path)?.code !== "http_503") {
		if (Date.now() > deadline) throw new Error("No reattachment retry");
		await Bun.sleep(25);
	}

	const status = await f.run({
		args: ["delivery", "status"],
		env: { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" },
	});

	expect(status.exitCode, status.stderr).toBe(0);
	expect(JSON.parse(status.stdout).data).toMatchObject({ state: "retrying", phase: "supervisor", code: "http_503" });
	f.api.state.profileStatus = 200;

	while (f.storage.getNativeAttachment("codex:one")?.connection.generation === registration.generation) {
		if (Date.now() > deadline) throw new Error("No automatic reattachment after server recovery");
		await Bun.sleep(25);
	}

	expect(f.api.state.registrations).toBe(1);
});

test("Codex recovery survives more than five retries and reuses the loaded thread when its socket returns", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	const supervisor = readSupervisor(path);
	const parked = `${f.native.path}.parked`;
	renameSync(f.native.path, parked);
	f.native.disconnect();
	const deadline = Date.now() + 90000;

	while (readSupervisor(path)?.code !== "codex_daemon_required") {
		if (Date.now() > deadline) throw new Error("Missing socket did not enter retry state");
		await Bun.sleep(25);
	}

	expect(readSupervisor(path)).toMatchObject({ state: "retrying", pid: supervisor?.pid });
	expect(existsSync(path)).toBe(false);
	const apiRequests = f.api.requests.length;

	for (const event of ["UserPromptSubmit", "Stop"]) {
		const hook = await f.run({
			args: ["hooks", "deliver", "--via", "codex", "--native-socket", f.native.path],
			input: JSON.stringify({ hook_event_name: event, session_id: "one", cwd: f.directory }),
		});

		expect(hook).toEqual({ exitCode: 0, stdout: "", stderr: "" });
	}

	expect(f.api.requests.length).toBe(apiRequests);
	expect(existsSync(path)).toBe(false);

	while ((readSupervisor(path)?.attempt ?? 0) < 6) {
		if (Date.now() > deadline) throw new Error("Missing socket did not reach a sixth retry");
		await Bun.sleep(25);
	}

	expect(readSupervisor(path)).toMatchObject({ state: "retrying", pid: supervisor?.pid });
	expect(supervisorIsLive(supervisor!)).toBe(true);
	renameSync(parked, f.native.path);

	while (f.storage.getNativeAttachment("codex:one")?.connection.generation === attachment.connection.generation) {
		if (Date.now() > deadline) throw new Error("Socket restoration did not recover delivery");
		await Bun.sleep(25);
	}

	expect(f.storage.getAssignment("codex:one")?.revision).toBe(attachment.assignmentRevision);
	expect(f.api.state.registrations).toBe(1);
	expect(f.native.requests.some(({ method }) => method === "thread/resume")).toBe(false);
}, 95000);

test("Desktop IPC startup persists its route and recovers through a replacement owner", async () => {
	const f = fixture();
	const codexHome = mkdtempSync("/tmp/yello-desktop-start-");
	cleanup.push(() => rmSync(codexHome, { recursive: true, force: true }));
	mkdirSync(join(codexHome, "ipc"));
	const desktop = await fakeCodexDesktop("one", join(codexHome, "ipc", "ipc.sock"));
	cleanup.push(() => desktop.close());
	// New top-level tasks omit this field until Desktop reloads their metadata.
	delete desktop.state.thread.parentThreadId;
	desktop.state.thread.threadSource = "user";
	const env = { CODEX_HOME: codexHome, CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const start = await f.run({ args: ["hooks", "session-start", "--via", "codex"], env });
	expect(start.exitCode, start.stderr).toBe(0);
	await f.expectReady(start);
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	expect(readRegistration(path)).toMatchObject({ desktopSocket: desktop.path });
	expect(readRegistration(path).nativeSocket).toBeUndefined();
	expect(readSupervisor(path)).toMatchObject({ desktopSocket: desktop.path });
	const status = await f.run({ args: ["delivery", "status"], env });
	expect(status.exitCode, status.stderr).toBe(0);
	expect(JSON.parse(status.stdout).data).toMatchObject({ transport: "desktop-ipc" });
	desktop.broadcast("client-status-changed", { clientId: desktop.state.owner, status: "disconnected" }, "router");
	desktop.state.owner = "replacement-window";
	const deadline = Date.now() + 10000;

	while (f.storage.getNativeAttachment("codex:one")?.connection.generation === attachment.connection.generation) {
		if (Date.now() > deadline) throw new Error("Desktop owner replacement did not recover delivery");
		await Bun.sleep(25);
	}

	expect(readRegistration(path)).toMatchObject({ desktopSocket: desktop.path });
	expect(f.storage.getAssignment("codex:one")?.revision).toBe(attachment.assignmentRevision);
	expect(f.api.state.registrations).toBe(1);
	expect(desktop.requests.some((request) => request.targetClientIds?.includes("replacement-window"))).toBe(true);
}, 15000);

test("terminal Codex protocol failures remain visible after the worker exits", async () => {
	const f = fixture();
	await f.expectReady(await f.run());
	const attachment = f.storage.getNativeAttachment("codex:one");

	if (!attachment) throw new Error("missing attachment");
	const path = attachment.connection.registration;
	const supervisor = readSupervisor(path);

	if (!supervisor) throw new Error("missing supervisor");
	f.native.notify("thread/status/changed", { threadId: "one", status: { type: 42 } });
	const deadline = Date.now() + 10000;

	while (supervisorIsLive(supervisor)) {
		if (Date.now() > deadline) throw new Error("Terminal failure did not stop the supervisor");
		await Bun.sleep(25);
	}

	expect(existsSync(path)).toBe(false);
	expect(readSupervisor(path)).toMatchObject({ state: "needs_action", code: "codex_protocol_error", attempt: 0 });

	const status = await f.run({
		args: ["delivery", "status"],
		env: { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" },
	});

	expect(status.exitCode, status.stderr).toBe(0);
	expect(JSON.parse(status.stdout).data).toMatchObject({ state: "needs_action", code: "codex_protocol_error" });
	expect(f.storage.getNativeAttachment("codex:one")).toEqual(attachment);
}, 15000);

test("unavailable Codex delivery warns, preserves identity, and later attaches to a native host", async () => {
	const f = fixture();
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
	const args = ["hooks", "session-start", "--via", "codex"];
	const start = await f.run({ args, env });
	expect(start.exitCode).toBe(0);
	expect(warning(start.stdout)).toContain("Yello incoming delivery is unavailable");
	expect(warning(start.stdout)).toContain("App Server nor Desktop IPC");
	const assignment = f.storage.getAssignment("codex:one");
	expect(assignment?.handle).toBeTruthy();
	expect(f.storage.getNativeAttachment("codex:one")).toBeNull();
	expect(existsSync(join(f.directory, "native", "codex", "one.json"))).toBe(false);
	const status = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
	expect(status.exitCode).toBe(0);
	expect(JSON.parse(status.stdout).data).toMatchObject({
		state: "needs_action",
		connection: "disconnected",
		code: "codex_delivery_unavailable",
		warnings: [
			{ code: "codex_delivery_unavailable", message: expect.stringContaining("incoming delivery is unavailable") },
		],
	});
	expect(warning((await f.run({ args, env })).stdout)).toContain("incoming delivery is unavailable");
	expect(f.storage.getAssignment("codex:one")).toEqual(assignment);
	expect(f.api.state.registrations).toBe(1);
	await f.expectReady(await f.run());
	expect(f.storage.getAssignment("codex:one")).toEqual(assignment);
	expect(f.storage.getStartup("codex:one")?.failure).toBeUndefined();
	const ready = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
	expect(JSON.parse(ready.stdout).data).toMatchObject({ connection: "ready", transport: "app-server", warnings: [] });
});

test.each(["automatic", "missing", "stale"])(
	"manually selected Codex identities report unavailable delivery with %s socket",
	async (socketState) => {
		const f = fixture();
		await f.expectReady(await f.run());
		const handle = f.storage.getAssignment("codex:one")!.handle;
		const explicit = socketState !== "automatic";
		const socket = join(f.directory, "missing.sock");

		if (socketState === "stale") {
			const listening = join(f.directory, "listening.sock");
			const server = Bun.serve({ unix: listening, fetch: () => new Response() });
			renameSync(listening, socket);
			server.stop(true);
			expect(existsSync(socket)).toBe(true);
		}

		const env = {
			CODEX_THREAD_ID: "manual",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
			...(explicit ? { YELLO_CODEX_NATIVE_SOCKET: socket } : {}),
		};

		const selected = await f.run({ args: ["agent", "use", handle, "--no-pretty"], env });
		expect(selected.exitCode, selected.stderr).toBe(0);
		const assignment = f.storage.getAssignment("codex:manual");
		expect(assignment?.handle).toBe(handle);
		expect(f.storage.getStartup("codex:manual")).toBeNull();

		const start = await f.run({
			args: ["hooks", "session-start", "--via", "codex"],
			env,
			input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "manual", cwd: f.directory }),
		});

		expect(warning(start.stdout)).toContain(
			explicit ? "codex_daemon_required" : "Yello incoming delivery is unavailable",
		);
		const before = readFileSync(join(f.directory, "state.json"), "utf8");
		const status = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
		expect(status.exitCode, status.stderr).toBe(0);
		const code = explicit ? "codex_daemon_required" : "codex_delivery_unavailable";
		expect(JSON.parse(status.stdout).data).toMatchObject({
			state: "needs_action",
			connection: "disconnected",
			code,
			warnings: [{ code }],
		});
		expect(readFileSync(join(f.directory, "state.json"), "utf8")).toBe(before);
		expect(f.storage.getAssignment("codex:manual")).toEqual(assignment);
		expect(f.storage.getNativeAttachment("codex:manual")).toBeNull();
		expect(f.api.state.registrations).toBe(1);

		const native = fakeCodexServer("manual");
		cleanup.push(() => native.close());

		const reachable = await f.run({
			args: ["delivery", "status", "--no-pretty"],
			env: { ...env, YELLO_CODEX_NATIVE_SOCKET: native.path },
		});

		expect(JSON.parse(reachable.stderr).error.code).toBe("native_attachment_required");
		expect(f.storage.getNativeAttachment("codex:manual")).toBeNull();
	},
);

test.each(["unavailable", "app-server", "desktop-ipc"] as const)(
	"startup retires a legacy connector and selects %s without replacing the identity",
	async (transport) => {
		const f = fixture();
		await f.expectReady(await f.run());
		const assignment = f.storage.getAssignment("codex:one");
		const attachment = f.storage.getNativeAttachment("codex:one")!;
		const path = attachment.connection.registration;
		const registration = readRegistration(path);
		const supervisor = readSupervisor(path)!;
		// Older hook connectors and supervisors have no native endpoint.
		delete registration.nativeSocket;
		delete supervisor.nativeSocket;
		writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });
		writeSupervisor(path, supervisor);
		const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
		const oldStatus = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
		expect(JSON.parse(oldStatus.stdout).data).toMatchObject({
			connection: "disconnected",
			warnings: [{ code: "codex_delivery_unavailable" }],
		});
		const args = ["hooks", "session-start", "--via", "codex"];

		if (transport === "app-server") args.push("--native-socket", f.native.path);

		if (transport === "desktop-ipc") {
			const ipc = join(f.directory, "codex", "ipc");
			mkdirSync(ipc, { recursive: true });
			const desktop = await fakeCodexDesktop("one", join(ipc, "ipc.sock"));
			cleanup.push(() => desktop.close());
		}

		const restarted = await f.run({ args, env });
		expect(restarted.exitCode).toBe(0);
		expect(supervisorIsLive(supervisor)).toBe(false);
		expect(f.storage.getAssignment("codex:one")).toEqual(assignment);
		expect(f.api.state.registrations).toBe(1);

		if (transport === "unavailable") {
			expect(warning(restarted.stdout)).toContain("incoming delivery is unavailable");
			expect(existsSync(path)).toBe(false);
			const unavailable = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
			expect(JSON.parse(unavailable.stdout).data).toMatchObject({
				connection: "disconnected",
				code: "codex_delivery_unavailable",
			});
		} else {
			await f.expectReady(restarted);
			expect(readRegistration(path).generation).not.toBe(registration.generation);
			const status = await f.run({ args: ["delivery", "status", "--no-pretty"], env });
			expect(JSON.parse(status.stdout).data).toMatchObject({ connection: "ready", transport, warnings: [] });
		}
	},
	15000,
);

test.each([
	{ staleRegistration: true, exits: false },
	{ staleRegistration: false, exits: false },
	{ staleRegistration: true, exits: true },
	{ staleRegistration: false, exits: true },
])("native upgrade retires a recovering legacy supervisor: %j", async ({ staleRegistration, exits }) => {
	const f = fixture();
	await f.expectReady(await f.run());
	const assignment = f.storage.getAssignment("codex:one");
	const path = f.storage.getNativeAttachment("codex:one")!.connection.registration;
	const registration = readRegistration(path);
	const oldSupervisor = readSupervisor(path)!;
	process.kill(oldSupervisor.pid, "SIGTERM");
	const stopped = Date.now() + 5000;

	while (supervisorIsLive(oldSupervisor) && Date.now() < stopped) await Bun.sleep(10);
	expect(supervisorIsLive(oldSupervisor)).toBe(false);
	const script = join(f.directory, "legacy-supervisor.ts");
	writeFileSync(
		script,
		`
import { acquireProcessLease } from ${JSON.stringify(resolve(import.meta.dir, "../process-lease.ts"))};
import { writeSupervisor, supervisorPath } from ${JSON.stringify(resolve(import.meta.dir, "codex-supervisor-state.ts"))};
import { writeFileSync } from "node:fs";
const path = ${JSON.stringify(path)};
const release = acquireProcessLease(supervisorPath(path) + ".lock", new Error("busy"));
writeSupervisor(path, { version: 1, pid: process.pid, contextKey: "codex:one", serverUrl: ${JSON.stringify(f.api.origin)}, state: "retrying", attempt: 1 });
await Bun.stdin.text();
await Bun.sleep(150);
if (${JSON.stringify(exits)}) { release(); process.exit(0); }
const registration = { ...${JSON.stringify(registration)}, nativeSocket: undefined, generation: crypto.randomUUID(), socket: ${JSON.stringify(join(f.directory, "recovered.sock"))} };
const closed = Promise.withResolvers();
const server = Bun.serve({ unix: registration.socket, async fetch(request) {
  const body = await request.json();
  if (request.headers.get("authorization") !== "Bearer " + registration.token || body.generation !== registration.generation) return new Response(null, { status: 403 });
  if (new URL(request.url).pathname === "/close") closed.resolve();
  return Response.json({ ...registration, state: "ready" });
} });
writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });
await closed.promise;
server.stop(true);
await Bun.sleep(150);
release();
`,
	);
	const child = Bun.spawn([process.execPath, script], { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
	cleanup.push(async () => {
		child.kill();
		await child.exited;
	});
	const deadline = Date.now() + 3000;

	while (readSupervisor(path)?.pid !== child.pid && Date.now() < deadline) await Bun.sleep(10);
	const supervisor = readSupervisor(path);
	expect(supervisor?.pid).toBe(child.pid);

	if (!supervisor) throw new Error("Legacy supervisor did not start");

	if (staleRegistration) {
		delete registration.nativeSocket;
		writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });
	}

	child.stdin.end();

	const restarted = await f.run();
	await f.expectReady(restarted);
	expect(supervisorIsLive(supervisor)).toBe(false);
	expect(readRegistration(path).nativeSocket).toBe(f.native.path);
	expect(readRegistration(path).generation).not.toBe(registration.generation);
	expect(f.storage.getAssignment("codex:one")).toEqual(assignment);
	expect(f.api.state.registrations).toBe(1);
});
