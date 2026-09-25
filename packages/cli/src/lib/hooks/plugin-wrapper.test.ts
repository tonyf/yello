import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const wrapper = resolve(import.meta.dir, "../../../skill/scripts/yello");

test("a missing CLI produces a Codex UI warning without model context", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-wrapper-missing-"));

	try {
		const result = Bun.spawnSync(["/bin/sh", wrapper, "hooks", "session-start", "--via", "codex"], {
			env: { HOME: root, PATH: join(root, "empty") },
		});

		expect(result.exitCode).toBe(0);
		const output = JSON.parse(result.stdout.toString());
		expect(Object.keys(output)).toEqual(["systemMessage"]);
		expect(output.systemMessage).toContain("CLI is not installed");
		expect(output.systemMessage).toContain("yello login");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test.each([
	["YELLO_HOME", "custom/current/yello"],
	["YELLO_INSTALL_DIR", "custom/yello"],
	["XDG_DATA_HOME", "custom/yello/current/yello"],
	["YELLO_BIN", "custom"],
	["", "home/.local/bin/yello"],
	["", "home/.local/share/yello/current/yello"],
])("plugin hooks find %s installations without a shell PATH (%s)", (variable, relative) => {
	const root = mkdtempSync(join(tmpdir(), "yello-wrapper-"));

	try {
		const executable = join(root, relative);
		mkdirSync(dirname(executable), { recursive: true });
		writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
		const env: Record<string, string> = { HOME: join(root, "home"), PATH: join(root, "empty") };

		if (variable) env[variable] = join(root, "custom");
		const result = Bun.spawnSync(["/bin/sh", wrapper, "hooks", "session-start", "argument with spaces"], { env });
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toBe("hooks\nsession-start\nargument with spaces\n");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the shipped Codex plugin registers only session lifecycle hooks", () => {
	const plugin = JSON.parse(
		readFileSync(resolve(import.meta.dir, "../../../skill/.codex-plugin/plugin.json"), "utf8"),
	);

	const hooks = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../skill", plugin.hooks), "utf8")).hooks;
	expect(Object.keys(hooks).sort()).toEqual(["SessionEnd", "SessionStart"]);
	expect(hooks.SessionStart[0].hooks[0].command).toContain("hooks session-start --via codex");
	expect(hooks.SessionEnd[0].hooks[0].command).toContain("hooks session-end --via codex");
});

test("the shipped Claude plugin retires an ended session through SessionEnd", () => {
	const hooks = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../skill/hooks/claude.json"), "utf8")).hooks;
	expect(Object.keys(hooks).sort()).toEqual(["SessionEnd", "SessionStart", "UserPromptSubmit"]);
	expect(hooks.SessionEnd[0].hooks[0].args).toEqual(["hooks", "session-end", "--via", "claude"]);
	// Claude Code's 1.5-second SessionEnd budget rises to the largest hook timeout.
	expect(hooks.SessionEnd[0].hooks[0].timeout).toBeGreaterThanOrEqual(5);
});
