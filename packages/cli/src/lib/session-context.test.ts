import { expect, test } from "bun:test";
import { claudeContext, resolveSessionContext, supportsAutomaticDelivery } from "./session-context";

test("Codex parent and children resolve their own IDs independently of cwd", () => {
	const contexts = ["parent", "child-one", "child-two"].map((id) =>
		resolveSessionContext(undefined, { CODEX_THREAD_ID: id, PWD: "/same/path" }),
	);
	expect(new Set(contexts.map(({ key }) => key)).size).toBe(3);
});

test("Claude requires per-invocation context and children cannot claim the main channel", () => {
	expect(() => resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "session" })).toThrow("context hook");
	const main = claudeContext("session");
	const child = claudeContext("session", "child");
	for (const context of [main, child])
		expect(
			resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "session", YELLO_NATIVE_CONTEXT: context.key }),
		).toEqual(context);
	expect(supportsAutomaticDelivery(main)).toBe(true);
	expect(supportsAutomaticDelivery(child)).toBe(false);
});

test("missing context and inherited aliases fail instead of selecting a shared default", () => {
	expect(() => resolveSessionContext(undefined, {})).toThrow("No agent context");
	expect(() => resolveSessionContext(undefined, { CODEX_THREAD_ID: "child", YELLO_AGENT_SESSION: "parent" })).toThrow(
		"ambiguous",
	);
	expect(() => resolveSessionContext(undefined, { CODEX_THREAD_ID: "c", CLAUDE_CODE_SESSION_ID: "a" })).toThrow(
		"ambiguous",
	);
	expect(resolveSessionContext("registration", { CODEX_THREAD_ID: "c" }).key).toBe("explicit:registration");
	expect(resolveSessionContext(undefined, { YELLO_AGENT_SESSION: "explicit-worker" }).harness).toBe("standalone");
});

test("a current integration stamp disambiguates nested harnesses; stale stamps fail", () => {
	expect(
		resolveSessionContext(undefined, {
			CODEX_THREAD_ID: "c",
			CLAUDE_CODE_SESSION_ID: "a",
			YELLO_NATIVE_CONTEXT: "claude:a:main",
		}).key,
	).toBe("claude:a:main");
	expect(() =>
		resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: "new", YELLO_NATIVE_CONTEXT: "claude:old:main" }),
	).toThrow("does not match");
	expect(() =>
		resolveSessionContext(undefined, { CODEX_THREAD_ID: "c", YELLO_NATIVE_CONTEXT: "codex:c:extra" }),
	).toThrow("invalid");
});
