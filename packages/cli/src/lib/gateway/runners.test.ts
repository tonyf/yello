import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildClaudeArgs, buildCodexArgs, parseClaudeOutput, parseCodexOutput, runRunnerProcess } from "./runners";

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

describe("runner process lifecycle", () => {
	test("drains stdout and stderr before resolving", async () => {
		const abortController = new AbortController();
		const bytes = 1024 * 1024;
		const result = await runRunnerProcess(
			process.execPath,
			["-e", `process.stdout.write("o".repeat(${bytes})); process.stderr.write("e".repeat(${bytes}));`],
			{ cwd: import.meta.dir, timeoutMs: 5_000, signal: abortController.signal },
		);

		expect(result.exitCode).toBe(0);
		expect(result.stdout).toHaveLength(bytes);
		expect(result.stderr).toHaveLength(bytes);
	});

	test("Bun's attached no-orphans supervisor terminates descendants", async () => {
		const tempDir = mkdtempSync(join(tmpdir(), "yello-no-orphans-"));
		const pidFile = join(tempDir, "descendant.pid");
		let descendantPid: number | null = null;
		const supervisor = Bun.spawn(
			[
				process.execPath,
				"--no-orphans",
				"-e",
				[
					`const child = Bun.spawn([${JSON.stringify(process.execPath)}, "-e", "setInterval(() => {}, 1000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });`,
					`await Bun.write(${JSON.stringify(pidFile)}, String(child.pid));`,
					"setInterval(() => {}, 1000);",
				].join("\n"),
			],
			{
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore",
			},
		);

		try {
			const deadline = Date.now() + 2_000;
			while (!existsSync(pidFile) && Date.now() < deadline) await Bun.sleep(10);
			expect(existsSync(pidFile)).toBe(true);
			descendantPid = Number(readFileSync(pidFile, "utf8"));
			expect(isProcessAlive(descendantPid)).toBe(true);

			supervisor.kill("SIGTERM");
			await supervisor.exited;
			const exitDeadline = Date.now() + 2_000;
			while (isProcessAlive(descendantPid) && Date.now() < exitDeadline) await Bun.sleep(10);
			expect(isProcessAlive(descendantPid)).toBe(false);
		} finally {
			try {
				supervisor.kill("SIGKILL");
			} catch {
				/* already exited */
			}
			if (descendantPid && isProcessAlive(descendantPid)) {
				try {
					process.kill(descendantPid, "SIGKILL");
				} catch {
					/* already exited */
				}
			}
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	test("rejects without spawning when cancellation already happened", async () => {
		const abortController = new AbortController();
		abortController.abort();

		await expect(
			runRunnerProcess(process.execPath, ["-e", "process.exit(0)"], {
				cwd: import.meta.dir,
				timeoutMs: 5_000,
				signal: abortController.signal,
			}),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	test("reports external cancellation only after the child exits", async () => {
		const abortController = new AbortController();
		const run = runRunnerProcess(
			process.execPath,
			["-e", 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1_000);'],
			{ cwd: import.meta.dir, timeoutMs: 5_000, signal: abortController.signal },
		);
		setTimeout(() => abortController.abort(), 50);

		await expect(run).rejects.toMatchObject({ name: "AbortError" });
	});

	test("escalates an ignored timeout and keeps the static timeout summary", async () => {
		const abortController = new AbortController();
		const run = runRunnerProcess(
			process.execPath,
			["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1_000);'],
			{ cwd: import.meta.dir, timeoutMs: 50, signal: abortController.signal },
		);

		await expect(run).rejects.toEqual(
			expect.objectContaining({
				name: "RunnerError",
				summary: expect.stringContaining("runner timed out"),
			}),
		);
	});
});

function isProcessAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
