import { expect, test } from "bun:test";
import { processIdentity } from "./delivery/process-identity";
import {
	captureHarnessInstance,
	requireExplicitKey,
	resolveHookContext,
	resolveSessionContext,
} from "./session-context";

test("§5.1 flag wins, conflicts fail, and absent context is required", () => {
	const env = { CODEX_THREAD_ID: "thread", CLAUDE_CODE_SESSION_ID: "session", YELLO_AGENT_SESSION: "key" };
	expect(resolveSessionContext("flag", env)).toEqual({ key: "explicit:flag", harness: "standalone", source: "flag" });
	for (const conflict of [
		env,
		{ CODEX_THREAD_ID: "thread", CLAUDE_CODE_SESSION_ID: "session" },
		{ CLAUDE_CODE_SESSION_ID: "session", YELLO_AGENT_SESSION: "key" },
		{ CODEX_THREAD_ID: "thread", YELLO_AGENT_SESSION: "key" },
	])
		expect(() => resolveSessionContext(undefined, conflict)).toThrow(
			expect.objectContaining({ code: "session_context_conflict" }),
		);
	expect(() => resolveSessionContext(undefined, {})).toThrow(
		expect.objectContaining({ code: "session_context_required" }),
	);
	expect(resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "s" }).key).toBe("claude:s");
	expect(resolveSessionContext(undefined, { CODEX_THREAD_ID: "t" }).key).toBe("codex:t");
	expect(resolveSessionContext(undefined, { YELLO_AGENT_SESSION: "☀" }).key).toBe("explicit:☀");
});

test("explicit keys count scalars and reject controls, lone surrogates, and surrounding whitespace", () => {
	expect(requireExplicitKey("😀".repeat(256))).toBe("😀".repeat(256));
	for (const key of [
		"",
		" x",
		"x ",
		"\tx",
		"x\n",
		"x\u007f",
		"x\u0080",
		"x\u009f",
		"\ud800",
		"\udfff",
		"😀".repeat(257),
	])
		expect(() => resolveSessionContext(key, { CODEX_THREAD_ID: "t" })).toThrow(
			expect.objectContaining({ code: "invalid_session_context" }),
		);
	for (const key of ["invalid id", "x:y", "x".repeat(129)])
		expect(() => resolveSessionContext(undefined, { CODEX_THREAD_ID: key })).toThrow(
			expect.objectContaining({ code: "invalid_session_context" }),
		);
});

test.each([
	"SessionStart",
	"UserPromptSubmit",
	"Stop",
	"SubagentStart",
	"SubagentStop",
])("§5.2 %s uses stdin and Codex subagents use agent_id", (event) => {
	const input = { hook_event_name: event, session_id: "parent", agent_id: "child" };
	expect(resolveHookContext("codex", input).key).toBe(`codex:${event.startsWith("Subagent") ? "child" : "parent"}`);
	expect(resolveHookContext("claude", input).key).toBe("claude:parent");
	if (event.startsWith("Subagent"))
		expect(() => resolveHookContext("codex", { ...input, agent_id: undefined })).toThrow();
});

test("§5.3 captures CLAUDE_PID and does not fall back to the hook parent", () => {
	const processStart = processIdentity(process.pid);
	if (!processStart) throw new Error("Expected process identity");
	expect(captureHarnessInstance({ CLAUDE_PID: String(process.pid) })).toEqual({ pid: process.pid, processStart });
	for (const pid of [undefined, "", "0", "-1", "not-a-pid", "1.1", "999999999"])
		expect(captureHarnessInstance({ CLAUDE_PID: pid })).toBeNull();
});
