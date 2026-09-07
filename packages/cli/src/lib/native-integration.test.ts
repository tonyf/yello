import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ReceiverStore } from "./delivery/store";
import { contextHook, installNative } from "./native-integration";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function directory() {
	const root = mkdtempSync("/tmp/yello-hook-");
	roots.push(root);
	return root;
}

test("Claude rewriting preserves quoting, cwd, indirect calls, extra fields, and exit status", async () => {
	const root = directory();
	const input = {
		command:
			'printf \'%s\\n\' "$YELLO_NATIVE_CONTEXT"; sh -c \'printf "%s\\n" "$YELLO_NATIVE_CONTEXT"\'; pwd; exit 7',
		description: "example",
		timeout: 4000,
	};
	const result = contextHook("claude", {
		hook_event_name: "PreToolUse",
		session_id: "session",
		agent_id: "child",
		tool_name: "Bash",
		tool_input: input,
	});
	const updated = result.hookSpecificOutput;
	if (!updated) throw new Error("Expected rewritten input");
	expect(updated).not.toHaveProperty("permissionDecision");
	expect(updated.updatedInput).toMatchObject({ description: "example", timeout: 4000 });
	const child = Bun.spawn(["/bin/sh", "-c", updated.updatedInput.command], {
		cwd: root,
		env: { ...process.env, CODEX_THREAD_ID: "parent", YELLO_AGENT_SESSION: "old" },
		stdout: "pipe",
	});
	expect(await child.exited).toBe(7);
	expect(await new Response(child.stdout).text()).toBe(
		`claude:session:agent:child\nclaude:session:agent:child\n${realpathSync(root)}\n`,
	);
});

test("Codex stamping uses execution-time child ID instead of the hook's parent session ID", async () => {
	const result = contextHook("codex", {
		hook_event_name: "PreToolUse",
		session_id: "parent",
		tool_name: "Bash",
		tool_input: { command: 'printf "%s" "$YELLO_NATIVE_CONTEXT"' },
	});
	if (!result.hookSpecificOutput) throw new Error("Expected rewritten input");
	const child = Bun.spawn(["/bin/sh", "-c", result.hookSpecificOutput.updatedInput.command], {
		env: {
			...process.env,
			CODEX_THREAD_ID: "actual-child",
			YELLO_NATIVE_CONTEXT: "claude:stale:main",
			YELLO_AGENT_SESSION: "old",
		},
		stdout: "pipe",
	});
	expect(await child.exited).toBe(0);
	expect(await new Response(child.stdout).text()).toBe("codex:actual-child");
});

test("installation is repeatable and preserves unrelated handlers and settings", () => {
	const path = join(directory(), "settings.json");
	const other = { type: "command", command: "echo keep-me", timeout: 2 };
	writeFileSync(
		path,
		JSON.stringify({
			permissions: { deny: ["Bash(rm *)"] },
			hooks: { PreToolUse: [{ matcher: "Bash", hooks: [other] }] },
		}),
	);
	installNative("claude", path);
	const first = readFileSync(path, "utf8");
	installNative("claude", path);
	expect(readFileSync(path, "utf8")).toBe(first);
	const config = JSON.parse(first);
	expect(config.permissions).toEqual({ deny: ["Bash(rm *)"] });
	expect(config.hooks.PreToolUse[0].hooks).toEqual([other]);
	expect(config.hooks.PermissionRequest).toBeUndefined();
});

test("clear invalidates a previous main channel until the new session reconnects", () => {
	const store = new ReceiverStore(join(directory(), "state.sqlite"));
	try {
		store.registerNativeContext("claude:old:main", 100);
		expect(store.nativeContextCurrent("claude:old:main", 100)).toBe(true);
		store.registerNativeContext("claude:new:main", 100, "claude:old:main");
		expect(store.nativeContextCurrent("claude:old:main", 100)).toBe(false);
		expect(store.nativeContextCurrent("claude:new:main", 100)).toBe(true);
	} finally {
		store.close();
	}
});
