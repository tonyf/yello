import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";
import { parseSessionStart, registerCodexSession } from "./codex-session";

const saved = { ...process.env };
const dirs: string[] = [];
afterEach(() => {
	for (const key of ["CODEX_THREAD_ID", "YELLO_AGENT_SESSION", "YELLO_CONFIG_DIR", "YELLO_SERVER_URL"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const payload = { hook_event_name: "SessionStart", session_id: "hook-fixture", source: "startup" };
function isolate() {
	const dir = mkdtempSync(join(tmpdir(), "yello-hook-"));
	dirs.push(dir);
	process.env.YELLO_CONFIG_DIR = dir;
	process.env.YELLO_SERVER_URL = "https://hook.invalid";
	delete process.env.CODEX_THREAD_ID;
	delete process.env.YELLO_AGENT_SESSION;
	return new FileAgentStorage();
}

test("uses the hook session and silent private bootstrap, preserving explicit assignments", async () => {
	isolate();
	process.env.YELLO_AGENT_SESSION = "assigned-worker";
	let calls = 0;
	await registerCodexSession(payload, async (flags, options) => {
		calls++;
		expect(process.env.CODEX_THREAD_ID).toBe("hook-fixture");
		expect(process.env.YELLO_AGENT_SESSION).toBe("assigned-worker");
		expect(flags.open).toBe(false);
		expect(flags.capability).toBeUndefined();
		expect(options).toMatchObject({ emit: false, requireFrictionless: true, onlyIfUnassigned: true });
		return {} as never;
	});
	expect(calls).toBe(1);
	expect(process.env.CODEX_THREAD_ID).toBeUndefined();
});

test.each([
	"binding",
	"pending",
	"provisioning",
])("keeps an existing %s without contacting the server", async (kind) => {
	const storage = isolate();
	const key = "codex:hook-fixture";
	const url = "https://hook.invalid";
	if (kind === "binding") storage.setSession(key, "existing", url);
	if (kind === "pending") storage.stageRegistration(key, "pending", url);
	if (kind === "provisioning") storage.setProvisioning(key, url, { phase: "registering" } as never);
	const before = JSON.stringify([
		storage.getSession(key, url),
		storage.getRegistration(key, url),
		storage.getProvisioning(key, url),
	]);
	const result = await registerCodexSession(payload);
	expect(result.hookSpecificOutput.hookEventName).toBe("SessionStart");
	expect(
		JSON.stringify([
			storage.getSession(key, url),
			storage.getRegistration(key, url),
			storage.getProvisioning(key, url),
		]),
	).toBe(before);
});

test("rejects subagent payloads and mismatched sessions before registration", async () => {
	isolate();
	expect(() => parseSessionStart({ ...payload, hook_event_name: "SubagentStart", agent_id: "child" })).toThrow();
	process.env.CODEX_THREAD_ID = "another-task";
	await expect(
		registerCodexSession(payload, async () => {
			throw new Error("Must not register");
		}),
	).rejects.toThrow("mismatch");
});

test("missing human login exits without contacting a provider or registering", async () => {
	const storage = isolate();
	await expect(registerCodexSession(payload)).rejects.toMatchObject({ code: "missing_human_session" });
	expect(storage.getRegistration("codex:hook-fixture", "https://hook.invalid")).toBeNull();
});

test("accepts large provider hook envelopes without discarding the session fields", async () => {
	const { readHookInput } = await import("@/lib/session-hook");
	const input = {
		hook_event_name: "UserPromptSubmit",
		session_id: "large-prompt",
		cwd: "/project",
		prompt: "x".repeat(200000),
	};
	expect(await readHookInput(new Blob([JSON.stringify(input)]).stream())).toEqual(input);
	await expect(readHookInput(new Blob(["x".repeat(8 * 1024 * 1024 + 1)]).stream())).rejects.toThrow(
		"Hook input too large",
	);
});

test("the CLI consumes hook stdin and returns nonblocking JSON on setup failure", async () => {
	isolate();
	const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "../index.ts"), "codex", "session-start"], {
		env: { ...process.env },
		stdin: new Blob([JSON.stringify(payload)]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect(code).toBe(0);
	expect(err).toBe("");
	expect(JSON.parse(out).systemMessage).toContain("registration was skipped");
});
