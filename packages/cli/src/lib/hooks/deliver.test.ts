import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookDelivery, hookSessionEnd } from "./deliver";
import { parseHookInput } from "./input";

const cleanup: Array<() => void> = [];

afterEach(() => {
	while (cleanup.length) cleanup.pop()?.();
});

function environment(values: Record<string, string>) {
	const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
	Object.assign(process.env, values);
	cleanup.push(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
}

test("turn hook input accepts only its own events and reports the event", () => {
	const base = { session_id: "thread-1", cwd: "/tmp" };

	for (const event of ["Stop", "UserPromptSubmit"] as const)
		expect(
			parseHookInput(JSON.stringify({ ...base, hook_event_name: event }), "codex", ["Stop", "UserPromptSubmit"]),
		).toMatchObject({ event, context: { key: "codex:thread-1" } });

	expect(() =>
		parseHookInput(JSON.stringify({ ...base, hook_event_name: "SessionStart" }), "codex", [
			"Stop",
			"UserPromptSubmit",
		]),
	).toThrow("Stop or UserPromptSubmit");
	expect(() => parseHookInput(JSON.stringify({ ...base, hook_event_name: "Stop" }), "codex")).toThrow("SessionStart");
	expect(() => parseHookInput(JSON.stringify({ ...base, hook_event_name: "Whatever" }), "codex")).toThrow();
	expect(
		parseHookInput(JSON.stringify({ ...base, hook_event_name: "SessionEnd" }), "codex", ["SessionEnd"]).event,
	).toBe("SessionEnd");
});

test("a thread without a selected identity delivers nothing and ends quietly", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-deliver-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	environment({ YELLO_CONFIG_DIR: directory, YELLO_SERVER_URL: "https://test.example" });
	const context = { harness: "codex" as const, key: "codex:orphan", sessionId: "orphan" };
	expect(await hookDelivery(context, undefined, AbortSignal.timeout(2000))).toEqual([]);
	expect(await hookSessionEnd(context, AbortSignal.timeout(2000))).toBe(false);
});
