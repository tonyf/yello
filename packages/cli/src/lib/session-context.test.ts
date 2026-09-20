import { expect, test } from "bun:test";
import { resolveSessionContext } from "./session-context";

test("native contexts are namespaced and reject conflicting selectors", () => {
	expect(resolveSessionContext(undefined, { CODEX_THREAD_ID: "same" }).key).toBe("codex:same");
	expect(resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "same" }).key).toBe("claude:same");

	expect(resolveSessionContext(undefined, { PI_SESSION_ID: "same" })).toEqual({
		key: "pi:same",
		harness: "pi",
		sessionId: "same",
	});

	expect(resolveSessionContext(undefined, { HERMES_SESSION_ID: "same" })).toEqual({
		key: "hermes:same",
		harness: "hermes",
		sessionId: "same",
	});

	for (const env of [
		{ HERMES_SESSION_ID: "one", CODEX_THREAD_ID: "two" },
		{ HERMES_SESSION_ID: "one", CLAUDE_CODE_SESSION_ID: "two" },
		{ HERMES_SESSION_ID: "one", PI_SESSION_ID: "two" },
		{ HERMES_SESSION_ID: "one", YELLO_AGENT_SESSION: "two" },
		{ PI_SESSION_ID: "one", CODEX_THREAD_ID: "two" },
		{ PI_SESSION_ID: "one", CLAUDE_CODE_SESSION_ID: "two" },
		{ PI_SESSION_ID: "one", YELLO_AGENT_SESSION: "two" },
		{ CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "two" },
		{ CODEX_THREAD_ID: "one", YELLO_AGENT_SESSION: "alias" },
		{ CLAUDE_CODE_SESSION_ID: "one", YELLO_AGENT_SESSION: "alias" },
	])
		expect(() => resolveSessionContext(undefined, env)).toThrow("Conflicting session variables");
});

test("explicit context overrides conflicting environment but cannot bypass validation", () => {
	const env = { CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "two" };
	expect(resolveSessionContext("worker", env)).toEqual({
		key: "explicit:worker",
		harness: "standalone",
		source: "flag",
	});

	for (const value of ["", " worker", "worker\n", "\ud800", "x".repeat(257)])
		expect(() => resolveSessionContext(value, env)).toThrow("Session keys require");
	expect(() => resolveSessionContext(undefined, {})).toThrow("No agent context");
	expect(() => resolveSessionContext(undefined, { CODEX_THREAD_ID: "bad/id" })).toThrow("valid native session");
});
