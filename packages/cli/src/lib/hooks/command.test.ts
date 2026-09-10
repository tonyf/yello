import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { provisioningServer } from "./fixtures/provisioning-server";
import { closeRegistration, readRegistration } from "./registration";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});
const entrypoint = resolve(import.meta.dir, "../../index.ts");
function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "yello-hook-command-"));
	const api = provisioningServer();
	const native = fakeCodexServer();
	const storage = new FileAgentStorage(join(directory, "agent-auth-v2", "state.json"));
	new FileHumanCredentialStorage(join(directory, "credentials.json")).set(api.origin, {
		accessToken: "test-only-human",
		tokenType: "Bearer",
		expiresAt: new Date(Date.now() + 60000).toISOString(),
	});
	cleanup.push(async () => {
		const registration = storage.getStartup("codex:one")?.connection?.registration;
		try {
			if (registration) await closeRegistration(readRegistration(registration));
		} catch {
			/* Already closed. */
		}
		native.close();
		api.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const run = async (options: { args?: string[]; input?: string; preload?: string } = {}) => {
		const child = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				...(options.preload ? ["--preload", options.preload] : []),
				entrypoint,
				...(options.args ?? ["hooks", "session-start", "--via", "codex", "--native-socket", native.path]),
			],
			{
				env: {
					...process.env,
					YELLO_SENTRY_DSN: "",
					YELLO_CONFIG_DIR: directory,
					YELLO_SERVER_URL: api.origin,
					YELLO_NATIVE_REGISTRATION: "",
					CODEX_HOME: join(directory, "codex"),
					CLAUDE_CONFIG_DIR: join(directory, "claude"),
					CODEX_THREAD_ID: "parent",
					CLAUDE_CODE_SESSION_ID: "parent",
					YELLO_AGENT_SESSION: "parent",
				},
				stdin: new Blob([
					options.input ?? JSON.stringify({ hook_event_name: "SessionStart", session_id: "one", cwd: directory }),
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
	return { directory, api, native, storage, run };
}
function state(stdout: string) {
	const output = JSON.parse(stdout);
	expect(Object.keys(output)).toEqual(["hookSpecificOutput"]);
	expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
	return String(output.hookSpecificOutput.additionalContext);
}

test("malformed input and selector flags fail before any registration or assignment", async () => {
	const f = fixture();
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
	expect(existsSync(f.storage.file)).toBe(false);
});

test("uncertain registration is never repeated and server error content stays out of hook output", async () => {
	const f = fixture();
	f.api.state.failRegistration = true;
	for (let attempt = 0; attempt < 2; attempt++) {
		const result = await f.run();
		expect(result.exitCode).toBe(0);
		expect(result.stderr).toBe("");
		expect(state(result.stdout)).toContain("needs_action");
		expect(result.stdout).not.toContain("SECRET-MUST-NOT-REACH-HOOK");
	}
	expect(f.api.state.registrations).toBe(1);
	const record = f.storage.getStartup("codex:one");
	expect(f.storage.getProvisioning(`explicit:${record?.attemptId}`, f.api.origin)?.phase).toBe("registering");
	expect(f.storage.getAssignment("codex:one")).toBeNull();
});

test("failed bootstrap resumes the exact runtime and verifies the already committed profile", async () => {
	const f = fixture();
	f.api.state.failBootstrap = true;
	expect(state((await f.run()).stdout)).toContain("needs_action");
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	f.api.state.failBootstrap = false;
	expect(state((await f.run()).stdout)).toContain("ready");
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.api.state.registrations).toBe(1);
	const before = f.storage.getAssignment("codex:one")?.revision;
	expect(state((await f.run()).stdout)).toContain("ready");
	expect(f.storage.getAssignment("codex:one")?.revision).toBe(before);
	expect(f.native.requests.filter(({ method }) => method === "initialize")).toHaveLength(2);
});

test.each(["commitRegistration", "assignSession"])("crash before %s preserves the recovery attempt", async (method) => {
	const f = fixture();
	const preload = join(f.directory, "fault.ts");
	writeFileSync(
		preload,
		`import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))}; FileAgentStorage.prototype[${JSON.stringify(method)}] = () => { throw new Error("injected persistent transition failure"); };`,
	);
	expect(state((await f.run({ preload })).stdout)).toContain("needs_action");
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	expect(state((await f.run()).stdout)).toContain("ready");
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.api.state.registrations).toBe(1);
});

test("a concurrent unuse during bootstrap wins and the attempt remains available", async () => {
	const f = fixture();
	f.api.state.afterBootstrap = () => {
		f.storage.clearAssignment("codex:one", null);
	};
	const result = await f.run();
	expect(state(result.stdout)).toContain("skipped");
	expect(f.storage.getAssignment("codex:one")?.cleared).toBe(true);
	expect(f.api.state.registrations).toBe(1);
	expect(state((await f.run()).stdout)).toContain("skipped");
	expect(f.api.state.registrations).toBe(1);
});

test("revoked credentials never cause automatic replacement and unexpected approval is noninteractive", async () => {
	const f = fixture();
	expect(state((await f.run()).stdout)).toContain("ready");
	f.api.state.profileStatus = 403;
	expect(state((await f.run()).stdout)).toContain("needs_action");
	expect(f.api.state.registrations).toBe(1);
	const pending = fixture();
	pending.api.state.pending = true;
	const result = await pending.run();
	expect(state(result.stdout)).toContain("needs_action");
	expect(result.stdout).not.toContain("test-only");
	expect(result.stderr).toBe("");
	expect(pending.api.state.registrations).toBe(1);
});

test("install all reports partial configuration without modifying a malformed host file", async () => {
	const f = fixture();
	const first = await f.run({ args: ["hooks", "install", "--via", "all"] });
	expect(first.exitCode, first.stderr).toBe(0);
	const claude = join(f.directory, "claude", "settings.json");
	writeFileSync(claude, "malformed");
	const second = await f.run({ args: ["hooks", "install", "--via", "all"] });
	expect(second.exitCode).toBe(1);
	expect(JSON.parse(second.stdout).data.results).toMatchObject([
		{ via: "codex", configuration: "unchanged" },
		{ via: "claude", configuration: "failed" },
	]);
	expect(readFileSync(claude, "utf8")).toBe("malformed");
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
	expect(state(result.stdout)).toContain("timed out");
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
		`import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
const original = FileAgentStorage.prototype.setStartupConnection;
FileAgentStorage.prototype.setStartupConnection = function(...args) { original.apply(this, args); process.kill(process.pid, "SIGKILL"); };`,
	);
	const killed = await f.run({ preload });
	expect(killed.exitCode).not.toBe(0);
	const attemptId = f.storage.getStartup("codex:one")?.attemptId;
	expect(attemptId).toBeDefined();
	const resumed = await f.run();
	expect(state(resumed.stdout)).toContain("ready");
	expect(f.storage.getStartup("codex:one")?.attemptId).toBe(attemptId);
	expect(f.api.state.registrations).toBe(1);
});

test("credential replacement while bind completes cannot report ready", async () => {
	const f = fixture();
	const preload = join(f.directory, "replace-on-bind.ts");
	writeFileSync(
		preload,
		`import { FileAgentStorage } from ${JSON.stringify(resolve(import.meta.dir, "../agent-storage.ts"))};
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
	expect(state(result.stdout)).toContain("needs_action");
	expect(state(result.stdout)).not.toContain("Yello: ready");
	expect(f.api.state.registrations).toBe(1);
});
