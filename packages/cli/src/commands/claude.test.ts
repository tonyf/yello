import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { parseSessionStart, registerSession } from "@/lib/session-hook";

const keys = [
	"CODEX_THREAD_ID",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_ENV_FILE",
	"YELLO_AGENT_SESSION",
	"YELLO_CONFIG_DIR",
	"YELLO_SERVER_URL",
];
const previous = { ...process.env };
const directories: string[] = [];
afterEach(() => {
	for (const key of keys) {
		if (previous[key] === undefined) delete process.env[key];
		else process.env[key] = previous[key];
	}
	for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
const payload = { hook_event_name: "SessionStart", session_id: "claude-fixture", source: "startup" };
function isolate() {
	const path = mkdtempSync(join(tmpdir(), "yello-claude-hook-"));
	directories.push(path);
	for (const key of keys) delete process.env[key];
	process.env.YELLO_CONFIG_DIR = path;
	process.env.YELLO_SERVER_URL = "https://hook.invalid";
	process.env.CLAUDE_ENV_FILE = join(path, "env.sh");
	return { path, storage: new FileAgentStorage() };
}

test.each([
	"startup",
	"resume",
	"clear",
	"compact",
	"fork",
])("Claude %s uses its payload identity and persists it for later commands", async (source) => {
	const { path } = isolate();
	const file = join(path, "env.sh");
	writeFileSync(file, "export OTHER_HOOK=value\n");
	process.env.CODEX_THREAD_ID = "parent-codex";
	process.env.CLAUDE_CODE_SESSION_ID = "old-claude";
	await registerSession({ ...payload, source }, "claude", async (flags, options) => {
		expect(resolveSessionKey()).toEqual({ key: "claude:claude-fixture", source: "claude" });
		expect(flags.name).toBe("Claude Code session");
		expect(options).toMatchObject({ requireFrictionless: true, onlyIfUnassigned: true, emit: false });
		return {} as never;
	});
	expect(process.env.CODEX_THREAD_ID).toBe("parent-codex");
	expect(process.env.CLAUDE_CODE_SESSION_ID).toBe("old-claude");
	const shell = Bun.spawnSync(
		[
			"sh",
			"-c",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, not JavaScript.
			'. "$1"; printf "%s|%s|%s" "$OTHER_HOOK" "${CODEX_THREAD_ID-unset}" "$CLAUDE_CODE_SESSION_ID"',
			"sh",
			file,
		],
		{ env: { ...process.env } },
	);
	expect(shell.exitCode).toBe(0);
	expect(shell.stdout.toString()).toBe("value|unset|claude-fixture");
});

test("Claude preserves explicit worker selection in registration and environment exports", async () => {
	const { path } = isolate();
	process.env.YELLO_AGENT_SESSION = "assigned-worker";
	await registerSession(payload, "claude", async () => {
		expect(resolveSessionKey().key).toBe("explicit:assigned-worker");
		return {} as never;
	});
	expect(readFileSync(join(path, "env.sh"), "utf8")).not.toContain("YELLO_AGENT_SESSION");
});

test("Claude resumes only its own saved binding and preserves a pending attempt", async () => {
	const { storage } = isolate();
	const url = "https://hook.invalid";
	storage.setSession("codex:claude-fixture", "other-harness", url);
	storage.stageRegistration("claude:claude-fixture", "pending-claude", url);
	await registerSession(payload, "claude");
	expect(storage.getRegistration("claude:claude-fixture", url)?.agentId).toBe("pending-claude");
	expect(storage.getSession("codex:claude-fixture", url)?.agentId).toBe("other-harness");
});

test("invalid and subagent payloads cannot append shell code or start registration", async () => {
	const { path } = isolate();
	writeFileSync(join(path, "env.sh"), "unchanged");
	for (const value of [
		{ ...payload, session_id: "$(touch injected)" },
		{ ...payload, hook_event_name: "SubagentStart" },
	]) {
		await expect(registerSession(value, "claude")).rejects.toThrow();
	}
	expect(readFileSync(join(path, "env.sh"), "utf8")).toBe("unchanged");
	expect(() => parseSessionStart({ ...payload, source: "fork" }, "codex")).toThrow();
});

test("Claude without an environment file returns explicit identity setup context", async () => {
	isolate();
	delete process.env.CLAUDE_ENV_FILE;
	const result = await registerSession(payload, "claude", async () => ({}) as never);
	expect(result.hookSpecificOutput.additionalContext).toContain("CLAUDE_CODE_SESSION_ID=claude-fixture");
});

test("Claude CLI reads stdin and returns nonblocking JSON when human login is absent", async () => {
	const { path } = isolate();
	const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "../index.ts"), "claude", "session-start"], {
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
	expect(readFileSync(join(path, "env.sh"), "utf8")).toContain("CLAUDE_CODE_SESSION_ID='claude-fixture'");
});
