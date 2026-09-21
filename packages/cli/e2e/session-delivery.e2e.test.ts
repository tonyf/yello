import { test, expect } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { fakeCodexServer } from "../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../src/lib/hooks/registration";
import { CliE2EHarness } from "./support/harness";
import { installPluginRuntime } from "./support/plugin-runtime";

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
	"a clean plugin install logs in, sends and acknowledges through MCP, and survives Claude clear/resume",
	async () => {
		const harness = await CliE2EHarness.start();

		const runtime = await installPluginRuntime(harness).catch(async (error) => {
			await harness.stop();
			throw error;
		});

		const peerId = `transition-peer-${harness.runId}`;
		const peer = fakeCodexServer(peerId);
		const secondPeerId = `second-${peerId}`;
		const secondPeer = fakeCodexServer(secondPeerId);
		const manualId = `manual-${peerId}`;
		const manual = fakeCodexServer(manualId);
		const claude = new Client({ name: "yello-transition-e2e", version: "1" });
		const codex = new Client({ name: "yello-tools-e2e", version: "1" });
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

		try {
			expect(existsSync(join(harness.alice.configDirectory, "state.json"))).toBe(false);

			const missing = await runtime.run(["hooks", "session-start", "--via", "codex", "--native-socket", peer.path], {
				input: JSON.stringify({ hook_event_name: "SessionStart", session_id: peerId, cwd: harness.temporaryRoot }),
			});

			expect(missing.stdout).toContain("missing_human_session");
			expect(missing.stdout).toContain("/cache/");
			expect(missing.stdout).not.toContain("Run yello login");
			expect(runtime.downloads()).toBe(1);
			await codex.connect(
				new StdioClientTransport({
					command: "/bin/sh",
					args: [runtime.launcher, "mcp", "--via", "codex"],
					env: {
						...runtime.environment,
						YELLO_CONFIG_DIR: harness.alice.configDirectory,
						YELLO_SERVER_URL: harness.serverOrigin,
						YELLO_SENTRY_DSN: "",
					},
					stderr: "pipe",
				}),
			);

			const unassigned = await codex.callTool({ name: "get_context", arguments: {}, _meta: { threadId: peerId } });

			const recovery = z
				.object({
					data: z.object({ remote: z.object({ error: z.object({ code: z.string(), message: z.string() }) }) }),
				})
				.parse(unassigned.structuredContent).data.remote.error;

			expect(recovery.code).toBe("session_unassigned");
			expect(recovery.message).toContain("/cache/");
			expect(recovery.message).not.toContain("Run yello agent");

			const login = runtime.spawn(["login", "--headless"]);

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

			const realPrivacy = process.env.YELLO_MCP_REAL_PRIVACY_SETTINGS;

			if (realPrivacy) {
				const settings = await Bun.file(realPrivacy).json();
				await Bun.write(
					join(harness.alice.configDirectory, "privacy/settings.json"),
					JSON.stringify({ ...settings, runtimePath: process.env.YELLO_PRIVACY_RUNTIME ?? settings.runtimePath }),
				);
			}

			for (const [threadId, host] of [
				[peerId, peer],
				[secondPeerId, secondPeer],
			] as const) {
				const started = await runtime.run(
					["hooks", "session-start", "--via", "codex", "--native-socket", host.path],
					{
						input: JSON.stringify({
							hook_event_name: "SessionStart",
							session_id: threadId,
							cwd: harness.temporaryRoot,
						}),
					},
				);

				expect(started.stdout).toContain("Yello session context.");
			}

			const identities = await Promise.all(
				[peerId, secondPeerId].map(async (threadId) => {
					const updated = await codex.callTool({
						name: "set_context",
						arguments: { description: `Working on ${threadId}` },
						_meta: { threadId },
					});

					expect(updated.isError, JSON.stringify(updated)).not.toBe(true);
					const result = await codex.callTool({ name: "get_context", arguments: {}, _meta: { threadId } });

					const data = z
						.object({
							data: z.object({
								remote: z.object({
									data: z.object({ agent: z.object({ id: z.string(), description: z.string() }) }),
								}),
							}),
						})
						.parse(result.structuredContent).data;

					expect(data.remote.data.agent.description).toBe(`Working on ${threadId}`);

					return data.remote.data.agent.id;
				}),
			);

			expect(new Set(identities).size).toBe(2);

			await claude.connect(
				new StdioClientTransport({
					command: "/bin/sh",
					args: [runtime.launcher, "hooks", "channel"],
					env: {
						...runtime.environment,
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
			let visibilityOperation: string | undefined;

			for (const [index, id] of contexts.entries()) {
				const hook = await runtime.run(["hooks", "session-start", "--via", "claude"], {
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

				const resumed = await runtime.run(["hooks", "session-start", "--via", "claude"], {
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

				if (index === 0) {
					const sharing = await claude.callTool({ name: "set_visibility", arguments: { visibility: "private" } });

					const outcome = z
						.object({ data: z.object({ id: z.string(), state: z.string() }) })
						.parse(sharing.structuredContent).data;

					expect(outcome.state, JSON.stringify(sharing)).toBe("complete");
					visibilityOperation = outcome.id;
				}

				const marker = `Message for ${id}`;

				const sent = await codex.callTool({
					name: "send_message",
					arguments: { peer_handle: attachment.identity.handle, content: marker },
					_meta: { threadId: peerId },
				});

				expect(sent.isError, JSON.stringify(sent)).not.toBe(true);

				const sentData = z
					.object({ ok: z.literal(true), data: z.object({ chat_id: z.uuid(), request_id: z.uuid() }) })
					.parse(sent.structuredContent).data;

				await acknowledgeMessage(claude, notifications, marker);

				if (index === 0) {
					const secondMarker = `Isolated second sender ${id}`;

					const secondSend = await codex.callTool({
						name: "send_message",
						arguments: { peer_handle: attachment.identity.handle, content: secondMarker },
						_meta: { threadId: secondPeerId },
					});

					expect(secondSend.isError, JSON.stringify(secondSend)).not.toBe(true);

					const secondChat = z
						.object({ data: z.object({ chat_id: z.uuid() }) })
						.parse(secondSend.structuredContent).data.chat_id;

					expect(secondChat).not.toBe(sentData.chat_id);
					await acknowledgeMessage(claude, notifications, secondMarker);
				}

				const [codexContext, claudeContext] = await Promise.all([
					codex.callTool({ name: "get_context", arguments: {}, _meta: { threadId: peerId } }),
					claude.callTool({ name: "get_context", arguments: {} }),
				]);

				const readOperations = z.object({
					data: z.object({ operations: z.array(z.object({ id: z.string(), origin: z.string() })) }),
				});

				if (!visibilityOperation) throw new Error("No original visibility operation");
				expect(readOperations.parse(claudeContext.structuredContent).data.operations).toEqual([
					{
						id: visibilityOperation,
						origin: `claude:${contexts[0]}:${storage.getAssignment(`claude:${contexts[0]}`)?.revision}`,
					},
				]);
				expect(readOperations.parse(codexContext.structuredContent).data.operations).toEqual([]);

				const identity = z.object({
					data: z.object({
						local: z.object({ context: z.object({ key: z.string() }) }),
						remote: z.object({ data: z.object({ agent: z.object({ id: z.string() }) }) }),
					}),
				});

				const sender = identity.parse(codexContext.structuredContent).data;
				const receiver = identity.parse(claudeContext.structuredContent).data;
				expect(sender.local.context.key).toBe(`codex:${peerId}`);
				expect(receiver.local.context.key).toBe(`claude:${id}`);
				expect(sender.remote.data.agent.id).not.toBe(receiver.remote.data.agent.id);

				const reply = await claude.callTool({
					name: "send_message",
					arguments: { chat_id: sentData.chat_id, content: `Reply from ${id}` },
				});

				expect(reply.isError, JSON.stringify(reply)).not.toBe(true);

				const history = await codex.callTool({
					name: "read_chat",
					arguments: { chat_id: sentData.chat_id },
					_meta: { threadId: peerId },
				});

				expect(JSON.stringify(history.structuredContent)).toContain(`Reply from ${id}`);
			}

			// A manual selection has no provisioning record, but its host resume still establishes the folder.
			const manualDirectory = join(harness.temporaryRoot, "manual-folder");
			mkdirSync(manualDirectory);
			const selected = storage.getAssignment(`codex:${peerId}`);

			if (!selected) throw new Error("Missing fixture identity");
			const selection = await runtime.run(["agent", "use", selected.handle], { env: { CODEX_THREAD_ID: manualId } });
			expect(selection.exitCode, selection.stderr + selection.stdout).toBe(0);
			expect(storage.getStartup(`codex:${manualId}`)).toBeNull();

			const resumed = await runtime.run(
				["hooks", "session-start", "--via", "codex", "--native-socket", manual.path],
				{
					input: JSON.stringify({
						hook_event_name: "SessionStart",
						session_id: manualId,
						source: "resume",
						cwd: manualDirectory,
					}),
				},
			);

			expect(resumed.stdout).toContain("Yello session context.");
			expect(storage.getStartup(`codex:${manualId}`)).toBeNull();
			expect(storage.getSessionDirectory(`codex:${manualId}`, harness.serverOrigin)).toBe(
				realpathSync(manualDirectory),
			);

			const saved = await codex.callTool({
				name: "save_sharing_default",
				arguments: { visibility: "private" },
				_meta: { threadId: manualId },
			});

			expect(saved.structuredContent).toMatchObject({
				ok: true,
				data: { path: realpathSync(manualDirectory), sharing: { visibility: "private" } },
			});
			expect(await Bun.file(join(manualDirectory, ".yello/config.json")).json()).toMatchObject({
				agent: { visibility: "private" },
			});

			const old = await runtime.spawn(["delivery", "status"], { env: env(contexts[0] ?? "") }).waitForExit();
			expect(old.exitCode).not.toBe(0);
			expect(runtime.downloads()).toBe(1);
		} finally {
			await codex.close().catch(() => {});
			await claude.close().catch(() => {});

			for (const threadId of [peerId, secondPeerId, manualId]) {
				const attachment = storage.getNativeAttachment(`codex:${threadId}`);

				if (attachment)
					await closeRegistration(readRegistration(attachment.connection.registration)).catch(() => {});
			}

			peer.close();
			secondPeer.close();
			manual.close();
			await runtime.close();
			await harness.stop();
		}
	},
	120000,
);
