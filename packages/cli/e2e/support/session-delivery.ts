import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../../src/lib/hooks/registration";
import { exerciseEventAuthority } from "./event-authority";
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
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "state.json"));

	const native = ["delivery-receiver", "delivery-peer-one", "delivery-peer-two"].map((id) => ({
		id,
		host: fakeCodexServer(id),
	}));

	// The channel registers by its parent PID; this test process plays the Claude process.
	const claudePath = join(harness.alice.configDirectory, "native", "claude", `${process.pid}.json`),
		claudeId = "delivery-persistent";

	const claudeEnv = {
		YELLO_AGENT_SESSION: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: claudeId,
		CLAUDE_PID: String(process.pid),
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

		return { CODEX_THREAD_ID: id, CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: "" };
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
			expect(result.stdout).toContain("Yello session context.");
			const attachment = storage.getNativeAttachment(`codex:${id}`);

			if (!attachment?.identity.profileId) throw new Error(`No attached profile: ${id}`);
			expect(
				storage.getDeliveryPreference({
					contextKey: `codex:${id}`,
					serverUrl: harness.serverOrigin,
					profileId: attachment.identity.profileId,
				})?.selection,
			).toEqual({ mode: "all" });
			await until(async () => {
				const status = await harness.alice.spawn(["delivery", "status"], { env: envFor(id) }).waitForExit();

				return status.exitCode === 0;
			}, `delivery manager for ${id}`);
		}

		const [receiver, one, two] = native;

		if (!receiver || !one || !two) throw new Error("Missing native fixture");
		const target = storage.getNativeAttachment(`codex:${receiver.id}`)!.identity;

		const codexChats = new Map<string, string>();

		for (const source of [one, two]) {
			const chat = await run(["chats", "create", target.handle], envFor(source.id));
			codexChats.set(source.id, String(chat.id));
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

		// Hold both receipts after their read slices close. Status requests cannot reopen the peer streams.
		await until(
			async () => (await run(["delivery", "status"], envFor(receiver.id))).readConnections === 0,
			"sealed batches release read slots",
		);
		const heldContent = codexContents(receiver.host).find((content) => content.includes("ACK:"))!;

		const source = z
			.object({ source: z.object({ streamId: z.string() }) })
			.parse(JSON.parse(heldContent.split("\n")[1]!)).source;

		const completedReads = () =>
			harness
				.storageRequestLogs()
				.map(stripVTControlCharacters)
				.filter(
					(line) =>
						line.includes(`/streams/${encodeURIComponent(source.streamId)}/records?`) &&
						line.includes("finished processing request"),
				);

		await until(() => completedReads().length > 0, "directional read log evidence");
		await Bun.sleep(200);
		const readCount = completedReads().length;

		for (let i = 0; i < 3; i++) {
			expect(await run(["delivery", "status"], envFor(receiver.id))).toMatchObject({
				readConnections: 0,
				nativeQueue: 0,
			});
			await Bun.sleep(400);
		}

		expect(completedReads()).toHaveLength(readCount);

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

		const deletedChat = codexChats.get(one.id)!;
		expect(await harness.aliceHuman.deleteChat(deletedChat)).toMatchObject({ id: deletedChat });
		// Deletion has no mandatory hint. Exercise authoritative reconciliation at the production interval.
		await until(
			async () => {
				const status = await run(["delivery", "status"], envFor(receiver.id));

				return !z
					.array(z.object({ chatId: z.string() }))
					.parse(status.chats)
					.some((chat) => chat.chatId === deletedChat);
			},
			"deleted child retirement",
			40000,
		);
		expect(
			z
				.array(z.object({ chatId: z.string() }))
				.parse((await run(["delivery", "status"], envFor(receiver.id))).chats)
				.some((chat) => chat.chatId === codexChats.get(two.id)),
		).toBe(true);
		const replacement = await run(["chats", "create", target.handle], envFor(one.id));
		expect(replacement.id).not.toBe(deletedChat);
		await run(["chats", "send", String(replacement.id), "recreated peer chat"], envFor(one.id));
		await until(
			() => codexContents(receiver.host).some((content) => content.includes("recreated peer chat")),
			"replacement peer chat follows saved selection",
		);

		const replacementInput = receipt(
			codexContents(receiver.host).find((content) => content.includes("recreated peer chat"))!,
		);

		await run(
			[
				"delivery",
				"ack",
				"--chat",
				replacementInput.chat,
				"--batch",
				replacementInput.batch,
				"--receipt",
				replacementInput.receipt,
			],
			envFor(receiver.id),
		);

		// Recovery fences a writer that already presented a batch. The recovered writer must present it again
		// under a new receipt, and only that receipt may complete it.
		await run(["chats", "send", String(replacement.id), "held during recovery"], envFor(one.id));

		const held = () =>
			codexContents(receiver.host)
				.filter((content) => content.includes("held during recovery"))
				.map(receipt);

		await until(() => held().length > 0, "writer presents before recovery");
		const fencedInput = held()[0]!;
		const recovered = () => held().find((input) => input.receipt !== fencedInput.receipt);
		const inspected = await run(["delivery", "inspect", "--chat", String(replacement.id)], envFor(receiver.id));
		const owner = z.object({ ownerId: z.string() }).parse(inspected.owner);
		await run(
			[
				"delivery",
				"recover",
				"--chat",
				String(replacement.id),
				"--review-owner",
				owner.ownerId,
				"--review-tail",
				String(inspected.tail),
			],
			envFor(receiver.id),
		);
		await until(() => recovered() !== undefined, "explicitly recovered modern writer");

		const recoveredInput = recovered()!;
		expect(recoveredInput.batch).toBe(fencedInput.batch);

		const fenced = await harness.alice
			.spawn(
				[
					"delivery",
					"ack",
					"--chat",
					fencedInput.chat,
					"--batch",
					fencedInput.batch,
					"--receipt",
					fencedInput.receipt,
				],
				{
					env: envFor(receiver.id),
				},
			)
			.waitForExit();

		expect(fenced.exitCode).not.toBe(0);
		expect(JSON.parse(fenced.stderr)).toMatchObject({ ok: false, error: { code: "invalid_receipt_handle" } });

		await run(
			[
				"delivery",
				"ack",
				"--chat",
				recoveredInput.chat,
				"--batch",
				recoveredInput.batch,
				"--receipt",
				recoveredInput.receipt,
			],
			envFor(receiver.id),
		);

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
				args: ["hooks", "channel"],
				env: {
					...basicProcessEnvironment(),
					...claudeEnv,
					HOME: harness.alice.configDirectory,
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
		// Subscribing is the opt-in: events reach the agent while its chat selection is still unconfigured.
		await exerciseEventAuthority(harness, storage, persistent.agent.id, claudeEnv);

		const callEventTool = async (name: string, args: Record<string, string> = {}) => {
			const result = await claude.callTool({ name, arguments: args });
			expect(result.isError, JSON.stringify(result)).not.toBe(true);

			return z.object({ ok: z.literal(true), data: z.unknown() }).parse(result.structuredContent).data;
		};

		const subscribe = async (type: string, ruleKey?: string) => {
			const started = z
				.object({ id: z.string(), state: z.string(), result: z.unknown().optional() })
				.parse(await callEventTool("subscribe_events", ruleKey ? { type, key: ruleKey } : { type }));

			let completed = started.result;

			await until(async () => {
				const context = z
					.object({
						operations: z.array(z.object({ id: z.string(), state: z.string(), result: z.unknown().optional() })),
					})
					.parse(await callEventTool("get_context"));

				const current = context.operations.find((operation) => operation.id === started.id);
				expect(current?.state).not.toBe("failed");
				expect(current?.state).not.toBe("outcome_unknown");

				if (current?.state !== "complete") return false;
				completed = current.result;

				return true;
			}, `MCP subscription ${type}`);

			return z.object({ id: z.string() }).parse(completed);
		};

		// MCP and CLI reuse one rule, and explicit inbox claims keep this exact native context.
		const gmail = await subscribe("gmail", "gmail-*");
		expect(await callEventTool("list_event_subscriptions")).toEqual({
			data: [expect.objectContaining({ id: gmail.id, type: "gmail", key: "gmail-*" })],
		});
		expect(await callEventTool("claim_event_inbox")).toMatchObject({ state: "listening" });
		const probe = await subscribe("mcp-probe");
		expect(await callEventTool("unsubscribe_events", { subscription_id: probe.id })).toMatchObject({ id: probe.id });
		expect(await callEventTool("list_event_subscriptions")).toEqual({
			data: [expect.objectContaining({ id: gmail.id })],
		});
		const { key } = await harness.aliceHuman.createApiKey(["events:publish"]);

		const publish = async (id: string) => {
			const response = await fetch(`${harness.serverOrigin}/api/events`, {
				method: "POST",
				headers: { "content-type": "application/json", "x-api-key": key },
				body: JSON.stringify({
					event: { id, type: "gmail", key: "gmail-inbox", payload: { subject: `event ${id}` } },
				}),
			});

			expect(response.status).toBe(200);

			return z.object({ deliveries: z.array(z.object({ status: z.string() })) }).parse(await response.json());
		};

		expect((await publish("message-1")).deliveries).toEqual([expect.objectContaining({ status: "delivered" })]);
		await until(() => notifications.some((text) => text.includes("event message-1")), "Claude event delivery");
		const eventContent = notifications.find((text) => text.includes("event message-1"))!;

		const envelope = z
			.object({ batchId: z.string(), events: z.array(z.object({ deliveryId: z.string() })) })
			.parse(JSON.parse(eventContent.split("\n")[1] ?? ""));

		const deliveryId = envelope.events[0]!.deliveryId;
		const beforeRead = await run(["delivery", "status"], claudeEnv);
		expect(await callEventTool("read_event", { delivery_id: deliveryId })).toMatchObject({
			deliveryId,
			agentId: persistent.agent.id,
			subscriptionId: gmail.id,
			event: { id: "message-1", payload: { subject: "event message-1" } },
		});
		expect(await run(["delivery", "status"], claudeEnv)).toEqual(beforeRead);

		const eventInput = {
			inbox: true,
			batch: envelope.batchId,
			receipt: /--receipt (\S+)/.exec(eventContent)?.[1],
		};

		expect((await claude.callTool({ name: "acknowledge_batch", arguments: eventInput })).isError).not.toBe(true);
		expect((await publish("message-1")).deliveries).toEqual([expect.objectContaining({ status: "duplicate" })]);
		expect(await run(["delivery", "status"], claudeEnv)).toMatchObject({
			inbox: { state: "listening", position: "2", pending: null },
		});
		const eventNotifications = notifications.length;

		const firstChat = await run(["chats", "create", persistent.handle], envFor(one.id));
		await run(["chats", "send", String(firstChat.id), "selected peer backlog"], envFor(one.id));
		await Bun.sleep(600);
		expect(notifications).toHaveLength(eventNotifications);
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
