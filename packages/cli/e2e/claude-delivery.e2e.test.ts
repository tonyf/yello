import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { fakeCodexServer } from "../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../src/lib/hooks/registration";
import { CliE2EHarness } from "./support/harness";

// Runs a real interactive Claude Code turn using the signed-in account.
const liveTest = process.env.YELLO_RUN_CLAUDE_E2E === "1" ? test : test.skip;

const Receipt = z.object({ data: z.object({ receipt: z.object({ nextPosition: z.string() }).nullable() }) });

/** Real Claude Code must consume a channel event and commit its receipt through the plugin tools. */
liveTest(
	"Claude receives a live Yello message and acknowledges it through the installed channel",
	async () => {
		const executable = Bun.which(process.env.YELLO_CLAUDE_BINARY ?? "claude");

		if (!executable) throw new Error("Install Claude Code to run this test.");
		const harness = await CliE2EHarness.start();
		const sessionId = crypto.randomUUID();
		const claudeConfig = join(harness.temporaryRoot, "claude-config");
		const peerId = `claude-delivery-peer-${harness.runId}`;
		const peer = fakeCodexServer(peerId);
		const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));
		const peerEnv = { CODEX_THREAD_ID: peerId, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
		const receiverEnv = { CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: sessionId, YELLO_AGENT_SESSION: "" };
		let child: ReturnType<typeof Bun.spawn> | undefined;
		let stdout = "";
		const decoder = new TextDecoder();
		const marker = `ACK-${harness.runId}`;

		const run = async (args: string[]) => {
			const result = await harness.alice.spawn(args, { env: peerEnv }).waitForExit();
			expect(result.exitCode, result.stderr).toBe(0);

			return z.object({ data: z.record(z.string(), z.unknown()) }).parse(result.json).data;
		};

		try {
			mkdirSync(claudeConfig, { mode: 0o700 });
			const originalConfig = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

			const configPath = process.env.CLAUDE_CONFIG_DIR
				? join(originalConfig, ".claude.json")
				: join(homedir(), ".claude.json");

			const config = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(configPath, "utf8")));
			config.projects = { [realpathSync(harness.temporaryRoot)]: { hasTrustDialogAccepted: true } };
			writeFileSync(join(claudeConfig, ".claude.json"), JSON.stringify(config), { mode: 0o600 });
			const credentialsPath = join(originalConfig, ".credentials.json");

			if (existsSync(credentialsPath))
				writeFileSync(join(claudeConfig, ".credentials.json"), readFileSync(credentialsPath), { mode: 0o600 });

			const login = harness.alice.spawn(["login", "--headless"]);

			const event = z
				.object({ data: z.object({ userCode: z.string() }) })
				.parse(
					await login.readJsonLine(
						(value) => z.object({ type: z.literal("login.approval_required") }).safeParse(value).success,
						30000,
					),
				);

			await harness.aliceHuman.approveDevice(event.data.userCode);
			expect((await login.waitForExit()).exitCode).toBe(0);

			const started = await harness.alice.run(
				["hooks", "session-start", "--via", "codex", "--native-socket", peer.path],
				{
					input: JSON.stringify({
						hook_event_name: "SessionStart",
						session_id: peerId,
						cwd: harness.temporaryRoot,
					}),
					env: peerEnv,
				},
			);

			expect(started.stdout).toContain("Yello: ready.");
			child = Bun.spawn(
				[
					executable,
					"--session-id",
					sessionId,
					"--plugin-dir",
					resolve(import.meta.dir, "../skill"),
					"--dangerously-load-development-channels",
					"plugin:yello@inline",
					"--debug-file",
					join(harness.temporaryRoot, "claude-debug.log"),
					"--setting-sources",
					"",
					"--permission-mode",
					"dontAsk",
					"--allowedTools",
					"mcp__plugin_yello_yello__*",
					"--tools",
					"",
					"--",
					`This is an integration test. When a Yello channel batch arrives, call read_batch to read it in full, then call acknowledge_batch with the exact chat, batch, and receipt from that event and reply ${marker}. Do not acknowledge a batch you have not received. For now respond Ready.`,
				],
				{
					cwd: harness.temporaryRoot,
					env: {
						...process.env,
						...receiverEnv,
						CLAUDE_CONFIG_DIR: claudeConfig,
						// Reuse host authentication while keeping project settings and transcripts in the fixture.
						CLAUDE_SECURESTORAGE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? "",
						CLAUDECODE: "",
						CLAUDE_CODE_SESSION_ID: "",
						YELLO_SERVER_URL: harness.serverOrigin,
						YELLO_CONFIG_DIR: harness.alice.configDirectory,
						YELLO_BIN: harness.executable,
						YELLO_SENTRY_DSN: "",
						YELLO_DELIVERY_SOCKET: "",
						YELLO_DELIVERY_TOKEN: "",
					},
					terminal: {
						cols: 120,
						rows: 40,
						data(_terminal, data) {
							stdout += decoder.decode(data, { stream: true });
						},
					},
				},
			);

			const deadline = Date.now() + 90000;
			let confirmed = false;

			while (!storage.getNativeAttachment(`claude:${sessionId}`)) {
				if (child.exitCode !== null || Date.now() > deadline)
					throw new Error(`Claude did not attach: ${stdout.slice(-3000)}`);

				if (!confirmed && stdout.includes("Channels:")) {
					await Bun.sleep(1000);
					child.terminal?.write("\r");
					confirmed = true;
				}

				await Bun.sleep(50);
			}

			const attachment = storage.getNativeAttachment(`claude:${sessionId}`);

			if (!attachment) throw new Error("Missing Claude attachment");
			const chat = await run(["chats", "create", attachment.identity.handle]);
			const chatId = z.string().parse(chat.id);
			await run(["chats", "send", chatId, `Delivery probe ${harness.runId}`]);
			let acknowledged = false;

			while (Date.now() < deadline) {
				const result = await harness.alice.run(["delivery", "inspect", "--chat", chatId], { env: receiverEnv });

				if (
					result.exitCode === 0 &&
					Receipt.parse(result.json).data.receipt?.nextPosition !== "0" &&
					Receipt.parse(result.json).data.receipt !== null
				) {
					acknowledged = true;
					break;
				}

				if (child.exitCode !== null) break;
				await Bun.sleep(250);
			}

			expect(acknowledged, stdout.slice(-3000)).toBe(true);
			const transcriptPaths = [...new Bun.Glob(`projects/**/${sessionId}.jsonl`).scanSync(claudeConfig)];
			expect(transcriptPaths).toHaveLength(1);

			const readToolNames = () =>
				readFileSync(join(claudeConfig, transcriptPaths[0] ?? "missing"), "utf8")
					.split("\n")
					.slice(0, -1)
					.flatMap((line) => {
						const event = z
							.object({ type: z.literal("assistant"), message: z.object({ content: z.array(z.unknown()) }) })
							.safeParse(JSON.parse(line));

						if (!event.success) return [];

						return event.data.message.content.flatMap((block) => {
							const tool = z.object({ type: z.literal("tool_use"), name: z.string() }).safeParse(block);

							return tool.success ? [tool.data.name] : [];
						});
					});

			// The server receipt can commit before Claude flushes the tool call to its transcript.
			let toolNames = readToolNames();

			while (!toolNames.includes("mcp__plugin_yello_yello__acknowledge_batch") && Date.now() < deadline) {
				await Bun.sleep(100);
				toolNames = readToolNames();
			}

			expect(toolNames).toContain("mcp__plugin_yello_yello__read_batch");
			expect(toolNames).toContain("mcp__plugin_yello_yello__acknowledge_batch");
			const read = await harness.alice.spawn(["chats", "read", chatId], { env: peerEnv }).waitForExit();
			expect(read.exitCode, read.stderr).toBe(0);
			expect(read.stdout).toContain(marker);

			child.kill("SIGTERM");
			await child.exited;
			child.terminal?.close();
		} finally {
			child?.kill("SIGTERM");

			if (child) {
				await child.exited;
				child.terminal?.close();
			}

			const attachment = storage.getNativeAttachment(`codex:${peerId}`);

			if (attachment) await closeRegistration(readRegistration(attachment.connection.registration)).catch(() => {});
			peer.close();
			await harness.stop();
		}
	},
	180000,
);
