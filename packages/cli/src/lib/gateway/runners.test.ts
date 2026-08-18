import { describe, expect, test } from "bun:test";
import { buildClaudeArgs, buildCodexArgs, parseClaudeOutput, parseCodexOutput } from "./runners";

describe("claude runner helpers", () => {
	test("builds args for new and resumed sessions with extra args before the prompt", () => {
		expect(buildClaudeArgs({ prompt: "hello", sessionId: null, extraArgs: ["--danger"] })).toEqual([
			"-p",
			"--output-format",
			"json",
			"--danger",
			"hello",
		]);
		expect(buildClaudeArgs({ prompt: "hello", sessionId: "s1", extraArgs: ["--danger"] })).toEqual([
			"-p",
			"--output-format",
			"json",
			"--resume",
			"s1",
			"--danger",
			"hello",
		]);
	});

	test("injects the system prompt and monitor agents before extra args", () => {
		const monitor = { description: "reviews chats", prompt: "flag bad things", tools: [], model: "haiku" };
		expect(
			buildClaudeArgs({
				prompt: "hello",
				sessionId: "s1",
				systemPrompt: "gateway rules",
				agents: { "yello-chat-monitor": monitor },
				extraArgs: ["--danger"],
			}),
		).toEqual([
			"-p",
			"--output-format",
			"json",
			"--resume",
			"s1",
			"--append-system-prompt",
			"gateway rules",
			"--agents",
			JSON.stringify({ "yello-chat-monitor": monitor }),
			"--danger",
			"hello",
		]);
	});

	test("parses successful JSON output", () => {
		expect(parseClaudeOutput(JSON.stringify({ result: "reply", session_id: "session-1" }))).toEqual({
			text: "reply",
			sessionId: "session-1",
		});
	});

	test("fails on error subtype and invalid JSON", () => {
		expect(() => parseClaudeOutput(JSON.stringify({ subtype: "error", message: "bad" }))).toThrow("bad");
		expect(() => parseClaudeOutput("not json", "stderr")).toThrow("invalid JSON");
	});
});

describe("codex runner helpers", () => {
	test("builds args for new and resumed sessions with extra args before the prompt", () => {
		expect(buildCodexArgs({ prompt: "hello", sessionId: null, extraArgs: ["--profile", "fast"] })).toEqual([
			"exec",
			"--json",
			"--skip-git-repo-check",
			"--profile",
			"fast",
			"hello",
		]);
		// No -C in either variant: `codex exec resume` rejects it with a usage error
		// that exits 0; the child's cwd comes from Bun.spawn instead.
		expect(buildCodexArgs({ prompt: "hello", sessionId: "thread-1", extraArgs: [] })).toEqual([
			"exec",
			"resume",
			"thread-1",
			"--json",
			"--skip-git-repo-check",
			"hello",
		]);
	});

	test("passes the system prompt as a developer_instructions config override", () => {
		expect(
			buildCodexArgs({
				prompt: "hello",
				sessionId: null,
				systemPrompt: "gateway rules",
				extraArgs: [],
			}),
		).toEqual(["exec", "--json", "--skip-git-repo-check", "-c", "developer_instructions=gateway rules", "hello"]);
	});

	test("parses session id and the last agent message while skipping junk lines", () => {
		const stdout = [
			"not json",
			JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
			JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "first" } }),
			JSON.stringify({ type: "item.completed", item: { type: "tool_result", text: "ignored" } }),
			JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "last" } }),
		].join("\n");

		expect(parseCodexOutput(stdout)).toEqual({
			text: "last",
			sessionId: "thread-1",
		});
	});

	test("falls back to top-level session ids and errors without an agent message", () => {
		expect(
			parseCodexOutput(
				JSON.stringify({ session_id: "session-1" }) +
					"\n" +
					JSON.stringify({
						type: "item.completed",
						item: { type: "agent_message", text: "reply" },
					}),
			),
		).toEqual({
			text: "reply",
			sessionId: "session-1",
		});
		expect(() => parseCodexOutput(JSON.stringify({ type: "thread.started", thread_id: "thread-1" }))).toThrow(
			"no agent message",
		);
	});
});
