import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { provisioningServer } from "../src/lib/hooks/fixtures/provisioning-server";
import { FileHumanCredentialStorage } from "../src/lib/human-auth-storage";
import { claudeToolModel } from "./support/claude-tool-model";

// Runs actual Claude Code with a local deterministic model; no provider credentials or tokens are used.
const liveTest = process.env.YELLO_RUN_CLAUDE_E2E === "1" ? test : test.skip;

const plugin = resolve(import.meta.dir, "../skill");

const Output = z.object({ session_id: z.string(), result: z.string(), num_turns: z.number() });

/** Real Claude Code: the packaged plugin's hook and channel bind a session with no per-session setup. */
liveTest(
	"the Claude Code plugin binds a session through its channel on startup and on resume",
	async () => {
		const executable = Bun.which(process.env.YELLO_CLAUDE_BINARY ?? "claude");

		if (!executable)
			throw new Error("Install Claude Code or set YELLO_CLAUDE_BINARY before running the plugin test.");
		const root = mkdtempSync(join(tmpdir(), "yello-claude-plugin-"));
		const config = join(root, "yello");
		const cwd = join(root, "project");
		mkdirSync(config, { recursive: true, mode: 0o700 });
		mkdirSync(cwd);
		const api = provisioningServer();
		// Slower than Claude Code's 1.5-second SessionEnd budget: only a detached worker can finish.
		api.state.expireDelay = 2500;
		const model = claudeToolModel();
		new FileHumanCredentialStorage(join(config, "state.json")).set(api.origin, {
			accessToken: "test-only-human",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 3600000).toISOString(),
		});
		const wrapper = join(config, "yello");
		writeFileSync(
			wrapper,
			`#!/bin/sh\nexec ${process.execPath} --no-env-file ${resolve(import.meta.dir, "../src/index.ts")} "$@"\n`,
			{ mode: 0o755 },
		);
		const storage = new FileAgentStorage(join(config, "state.json"));

		const env = {
			...process.env,
			CLAUDE_CONFIG_DIR: join(root, "claude"),
			ANTHROPIC_API_KEY: "test-only-local-model",
			ANTHROPIC_BASE_URL: model.origin,
			CLAUDE_CODE_OAUTH_TOKEN: "",
			CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
			ENABLE_TOOL_SEARCH: "false",
			YELLO_SERVER_URL: api.origin,
			YELLO_CONFIG_DIR: config,
			YELLO_BIN: wrapper,
			YELLO_SENTRY_DSN: "",
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
			CLAUDECODE: "",
		};

		const claude = async (label: string, args: string[]) => {
			const debug = join(root, `${label}.log`);

			const child = Bun.spawn(
				[
					executable,
					...args,
					"--plugin-dir",
					plugin,
					"--dangerously-load-development-channels",
					"plugin:yello@inline",
					"--setting-sources",
					"",
					"--permission-mode",
					"dontAsk",
					"--tools",
					"",
					"--allowedTools",
					"mcp__plugin_yello_yello__get_context",
					"--max-turns",
					"4",
					"--output-format",
					"json",
					"--debug-file",
					debug,
					"-p",
					"Call Yello get_context once, then report the exact agent handle and local context key returned by that tool. Do not call any other tools or change sharing.",
				],
				{ cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
			);

			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited,
			]);

			expect(exitCode, stderr + stdout).toBe(0);
			const log = existsSync(debug) ? readFileSync(debug, "utf8") : "";

			return { ...Output.parse(JSON.parse(stdout)), log };
		};

		try {
			const sessionId = crypto.randomUUID();
			const startup = await claude("startup", ["--session-id", sessionId]);
			expect(startup.session_id).toBe(sessionId);
			expect(startup.log).toContain('MCP server "plugin:yello:yello": Successfully connected');
			expect(startup.log).toContain("Yello: ready.");
			const key = `claude:${sessionId}`;
			const record = storage.getStartup(key);
			expect(record?.phase).toBe("selected");
			const attachment = storage.getNativeAttachment(key);

			if (!attachment || !record?.identity) throw new Error("The hook did not save its identity and attachment.");
			expect(attachment.connection.registration).toContain(join(config, "native", "claude"));
			expect(startup.result).toContain(record.identity.handle);
			expect(startup.result).toContain(key);
			expect(startup.num_turns).toBeGreaterThan(1);
			expect(model.calls).toEqual(["mcp__plugin_yello_yello__get_context"]);
			expect(model.results[0]).toContain(key);
			// The channel exits with its Claude process and removes its registration.
			expect(existsSync(attachment.connection.registration)).toBe(false);

			// SessionEnd's detached worker expires the runtime this session provisioned; credentials stay for the resume.
			for (const deadline = Date.now() + 10000; !api.state.expirations.length && Date.now() < deadline;)
				await Bun.sleep(100);
			expect(api.state.expirations).toEqual([{ profileId: attachment.identity.profileId }]);
			expect(await storage.getAgentConnection(record.identity.agentId)).not.toBeNull();
			const resumed = await claude("resume", ["--resume", sessionId]);
			expect(resumed.log).toContain("Yello: ready.");
			expect(resumed.result).toContain(key);
			expect(storage.getStartup(key)?.identity?.handle).toBe(record.identity.handle);
			expect(storage.getNativeAttachment(key)?.connection.generation).not.toBe(attachment.connection.generation);
			expect(api.state.registrations).toBe(1);

			for (const deadline = Date.now() + 10000; api.state.expirations.length < 2 && Date.now() < deadline;)
				await Bun.sleep(100);
			expect(api.state.expirations).toHaveLength(2);
		} finally {
			api.close();
			model.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	180000,
);
