import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../../src/lib/hooks/registration";
import type { CliE2EHarness } from "./harness";
import { basicProcessEnvironment } from "./managed-process";

const Envelope = z.object({ chatId: z.string(), batchId: z.string(), end: z.string() });

function receipt(content: string) {
	const data = Envelope.parse(JSON.parse(content.split("\n")[1] ?? ""));
	const handle = /--receipt (\S+)/.exec(content)?.[1];

	if (!handle) throw new Error("No receipt in native envelope");

	return { chat: data.chatId, batch: data.batchId, receipt: handle };
}

async function until(predicate: () => boolean | Promise<boolean>, label: string, timeout = 20000) {
	const end = Date.now() + timeout;

	while (!(await predicate())) {
		if (Date.now() >= end) throw new Error(`Timed out: ${label}`);
		await Bun.sleep(100);
	}
}

function codexContents(native: ReturnType<typeof fakeCodexServer>) {
	return native.requests
		.filter((request) => request.method === "turn/start")
		.map(
			(request) =>
				z.object({ params: z.object({ toolOutput: z.object({ output: z.string() }) }) }).parse(request).params
					.toolOutput.output,
		);
}

/** Real CLI/auth/database/Redis/S2 boundaries, with host protocol fixtures instead of AI model turns. */
// oxlint-disable-next-line complexity/complexity -- Keep the live exchange and its host/process cleanup in one fixture scope.
export async function exerciseSessionDelivery(harness: CliE2EHarness) {
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "agent-auth-v2", "state.json"));

	const native = ["delivery-receiver", "delivery-peer-one", "delivery-peer-two"].map((id) => ({
		id,
		host: fakeCodexServer(id),
	}));

	const claudePath = join(harness.temporaryRoot, "delivery-claude.json"),
		claudeId = "delivery-persistent";

	const claudeEnv = {
		YELLO_AGENT_SESSION: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: claudeId,
		YELLO_NATIVE_REGISTRATION: claudePath,
	};

	const claude = new Client({ name: "yello-delivery-e2e", version: "1" });
	const notifications: string[] = [];
	claude.setNotificationHandler(
		z.object({ method: z.literal("notifications/claude/channel"), params: z.object({ content: z.string() }) }),
		(notification) => {
			notifications.push(notification.params.content);
		},
	);

	const run = async (args: string[], env: Record<string, string>) => {
		// Bypass the legacy helper that provisions one manual writer for each send.
		const result = await harness.alice.spawn(args, { env }).waitForExit();
		expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);

		return z.object({ data: z.record(z.string(), z.unknown()) }).parse(result.json).data;
	};

	const envFor = (id: string) => {
		const attachment = storage.getNativeAttachment(`codex:${id}`);

		if (!attachment) throw new Error(`No attachment: ${id}`);

		return {
			CODEX_THREAD_ID: id,
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
			YELLO_NATIVE_REGISTRATION: attachment.connection.registration,
		};
	};

	try {
		for (const { id, host } of native) {
			const result = await harness.alice.run(
				["hooks", "session-start", "--via", "codex", "--native-socket", host.path],
				{
					input: JSON.stringify({ hook_event_name: "SessionStart", session_id: id, cwd: harness.temporaryRoot }),
				},
			);

			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stdout).toContain("all current and future chats");
			await until(async () => {
				const status = await harness.alice.spawn(["delivery", "status"], { env: envFor(id) }).waitForExit();

				return status.exitCode === 0;
			}, `delivery manager for ${id}`);
		}

		const [receiver, one, two] = native;

		if (!receiver || !one || !two) throw new Error("Missing native fixture");
		const target = storage.getNativeAttachment(`codex:${receiver.id}`)!.identity;

		for (const source of [one, two]) {
			const chat = await run(["chats", "create", target.handle], envFor(source.id));
			await run(["chats", "send", String(chat.id), `from ${source.id}`], envFor(source.id));
		}

		try {
			await until(
				() => codexContents(receiver.host).filter((text) => text.includes("ACK:")).length === 2,
				"both new chats in one Codex context",
			);
		} catch (error) {
			const status = await run(["delivery", "status"], envFor(receiver.id));
			throw new Error(
				`${String(error)}; receiver=${JSON.stringify(status)}; nativeMethods=${JSON.stringify(receiver.host.requests.map((request) => request.method))}; contents=${JSON.stringify(codexContents(receiver.host).map((text) => text.slice(0, 80)))}`,
			);
		}
		for (const content of codexContents(receiver.host)) {
			if (!content.includes("ACK:")) continue;
			const input = receipt(content);
			await run(
				["delivery", "read", "--chat", input.chat, "--batch", input.batch, "--receipt", input.receipt],
				envFor(receiver.id),
			);
			await run(
				["delivery", "ack", "--chat", input.chat, "--batch", input.batch, "--receipt", input.receipt],
				envFor(receiver.id),
			);
		}

		expect(
			storage.getDeliveryPreference({
				contextKey: `codex:${receiver.id}`,
				serverUrl: harness.serverOrigin,
				profileId: target.profileId!,
			})?.selection,
		).toEqual({ mode: "all" });

		const created = await run(
			["agent", "create", "--name", "Persistent delivery", "--username", `delivery-persistent-${harness.runId}`],
			{},
		);
		const persistent = z.object({ agent: z.object({ id: z.string() }), handle: z.string() }).parse(created);
		await harness.aliceHuman.updateAgent(persistent.agent.id, { kind: "persistent" });
		await claude.connect(
			new StdioClientTransport({
				command: harness.executable,
				args: [
					"hooks",
					"connect",
					"--via",
					"claude",
					"--context",
					claudeId,
					"--registration",
					claudePath,
					"--channel-enabled",
				],
				env: {
					...basicProcessEnvironment(),
					...claudeEnv,
					YELLO_CONFIG_DIR: harness.alice.configDirectory,
					YELLO_SERVER_URL: harness.serverOrigin,
					YELLO_SENTRY_DSN: "",
				},
				stderr: "pipe",
			}),
		);
		await until(() => existsSync(claudePath), "Claude registration");
		const before = storage.listIdentities(harness.serverOrigin).length;
		const selected = await run(["agent", "use", persistent.handle], claudeEnv);
		expect(selected.delivery).toMatchObject({ askDelivery: true, delivery: { selection: { mode: "unconfigured" } } });
		expect(storage.getStartup(`claude:${claudeId}`)).toBeNull();
		expect(storage.listIdentities(harness.serverOrigin)).toHaveLength(before);
		const firstChat = await run(["chats", "create", persistent.handle], envFor(one.id));
		await run(["chats", "send", String(firstChat.id), "selected peer backlog"], envFor(one.id));
		await Bun.sleep(600);
		expect(notifications).toHaveLength(0);
		const firstPeer = storage.getNativeAttachment(`codex:${one.id}`)!.identity;
		await run(["delivery", "listen", "--peer", firstPeer.handle], claudeEnv);
		await until(
			() => notifications.some((text) => text.includes("selected peer backlog")),
			"Claude selected peer delivery",
		);
		const secondChat = await run(["chats", "create", persistent.handle], envFor(two.id));
		await run(["chats", "send", String(secondChat.id), "excluded peer backlog"], envFor(two.id));
		await Bun.sleep(600);
		expect(notifications.some((text) => text.includes("excluded peer backlog"))).toBe(false);
		await run(["delivery", "pause"], claudeEnv);
		const firstInput = receipt(notifications.find((text) => text.includes("selected peer backlog"))!);
		expect((await claude.callTool({ name: "read_batch", arguments: firstInput })).isError).not.toBe(true);
		expect((await claude.callTool({ name: "acknowledge_batch", arguments: firstInput })).isError).not.toBe(true);
		await run(["delivery", "listen", "--all"], claudeEnv);
		await until(
			() => notifications.some((text) => text.includes("excluded peer backlog")),
			"Claude all-chat catchup",
		);
		const oldInput = receipt(notifications.find((text) => text.includes("excluded peer backlog"))!);
		const previousGeneration = readRegistration(claudePath).generation;
		const switched = await run(["agent", "use", target.handle], claudeEnv);
		expect(switched.delivery).toMatchObject({ state: "ready", handle: target.handle });
		await until(async () => {
			const status = await harness.alice.spawn(["delivery", "status"], { env: claudeEnv }).waitForExit();
			return status.exitCode === 0;
		}, "replacement identity delivery manager");
		expect(await run(["delivery", "status"], claudeEnv)).toMatchObject({
			profileId: target.profileId,
			connection: "ready",
		});
		expect(readRegistration(claudePath).generation).not.toBe(previousGeneration);
		expect((await claude.callTool({ name: "acknowledge_batch", arguments: oldInput })).isError).toBe(true);
	} finally {
		await claude.close().catch(() => {});

		for (const { id, host } of native) {
			const attachment = storage.getNativeAttachment(`codex:${id}`);

			if (attachment) await closeRegistration(readRegistration(attachment.connection.registration)).catch(() => {});
			host.close();
		}
	}
}
