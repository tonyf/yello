import { test, expect } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { fakeCodexServer } from "../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../src/lib/hooks/registration";
import { CliE2EHarness } from "./support/harness";
import { basicProcessEnvironment } from "./support/managed-process";

const liveTest = process.env.YELLO_RUN_CLI_E2E === "1" ? test : test.skip;

async function until(ready: () => boolean) {
	const deadline = Date.now() + 20000;

	while (!ready()) {
		if (Date.now() >= deadline) throw new Error("No Claude channel message");
		await Bun.sleep(50);
	}
}

async function acknowledgeMessage(claude: Client, notifications: string[], marker: string) {
	await until(() => notifications.some((text) => text.includes(marker)));
	const content = notifications.find((text) => text.includes(marker)) ?? "";
	const batch = z.object({ chatId: z.string(), batchId: z.string() }).parse(JSON.parse(content.split("\n")[1] ?? ""));
	const receipt = /--receipt (\S+)/.exec(content)?.[1];

	if (!receipt) throw new Error("No batch receipt");
	const input = { chat: batch.chatId, batch: batch.batchId, receipt };
	expect((await claude.callTool({ name: "read_batch", arguments: input })).isError).not.toBe(true);
	expect((await claude.callTool({ name: "acknowledge_batch", arguments: input })).isError).not.toBe(true);
}

/** Real Yello infrastructure and CLI; an MCP client exercises Claude's channel protocol. */
liveTest(
	"automatic delivery survives Claude SessionStart clear and resume",
	async () => {
		const harness = await CliE2EHarness.start();
		const peerId = `transition-peer-${harness.runId}`;
		const peer = fakeCodexServer(peerId);
		const claude = new Client({ name: "yello-transition-e2e", version: "1" });
		const storage = new FileAgentStorage(join(harness.alice.configDirectory, "state.json"));
		const contexts = ["before", "after"].map((name) => `transition-${name}-${harness.runId}`);
		const notifications: string[] = [];
		claude.setNotificationHandler(
			z.object({ method: z.literal("notifications/claude/channel"), params: z.object({ content: z.string() }) }),
			({ params }) => {
				notifications.push(params.content);
			},
		);

		const env = (id: string) => ({
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: id,
			CLAUDE_PID: String(process.pid),
			YELLO_AGENT_SESSION: "",
		});

		const peerEnv = { CODEX_THREAD_ID: peerId, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };

		const run = async (args: string[]) => {
			const result = await harness.alice.spawn(args, { env: peerEnv }).waitForExit();
			expect(result.exitCode, result.stderr).toBe(0);

			return z.object({ data: z.record(z.string(), z.unknown()) }).parse(result.json).data;
		};

		try {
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
				},
			);

			expect(started.stdout).toContain("Yello session context.");
			await claude.connect(
				new StdioClientTransport({
					command: harness.executable,
					args: ["hooks", "channel"],
					env: {
						...basicProcessEnvironment(),
						...env(contexts[0] ?? ""),
						HOME: harness.alice.configDirectory,
						YELLO_CONFIG_DIR: harness.alice.configDirectory,
						YELLO_SERVER_URL: harness.serverOrigin,
						YELLO_SENTRY_DSN: "",
					},
					stderr: "pipe",
				}),
			);
			let generation: string | undefined;

			for (const [index, id] of contexts.entries()) {
				const hook = await harness.alice.run(["hooks", "session-start", "--via", "claude"], {
					env: env(id),
					input: JSON.stringify({
						hook_event_name: "SessionStart",
						session_id: id,
						source: index === 0 ? "startup" : "clear",
						cwd: harness.temporaryRoot,
					}),
				});

				expect(hook.exitCode, hook.stderr).toBe(0);
				expect(hook.stdout).toContain("Yello: ready.");
				const attachment = storage.getNativeAttachment(`claude:${id}`);

				if (!attachment) throw new Error("No Claude attachment");
				const registration = readRegistration(attachment.connection.registration);
				expect(registration.contextKey).toBe(`claude:${id}`);
				expect(registration.generation).not.toBe(generation);
				generation = registration.generation;

				const resumed = await harness.alice.run(["hooks", "session-start", "--via", "claude"], {
					env: env(id),
					input: JSON.stringify({
						hook_event_name: "SessionStart",
						session_id: id,
						source: "resume",
						cwd: harness.temporaryRoot,
					}),
				});

				expect(resumed.stdout).toContain("Yello: ready.");
				expect(storage.getNativeAttachment(`claude:${id}`)?.identity.agentId).toBe(attachment.identity.agentId);
				const chat = await run(["chats", "create", attachment.identity.handle]);
				const marker = `Message for ${id}`;
				await run(["chats", "send", String(chat.id), marker]);
				await acknowledgeMessage(claude, notifications, marker);
			}

			const old = await harness.alice.spawn(["delivery", "status"], { env: env(contexts[0] ?? "") }).waitForExit();
			expect(old.exitCode).not.toBe(0);
		} finally {
			await claude.close().catch(() => {});
			const attachment = storage.getNativeAttachment(`codex:${peerId}`);

			if (attachment) await closeRegistration(readRegistration(attachment.connection.registration)).catch(() => {});
			peer.close();
			await harness.stop();
		}
	},
	120000,
);
