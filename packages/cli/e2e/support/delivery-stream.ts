import { expect } from "bun:test";
import { join } from "node:path";
import type {
	DeliveryBatch,
	DeliveryCursor,
	DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { HttpDeliveryClient } from "../../src/lib/delivery/client";
import { createAgentAuthClient } from "../../src/lib/runtime";
import type { CliClient } from "./cli";
import type { CliE2EHarness } from "./harness";
import type { AgentProfile } from "./types";

/** Real runtime credentials and production SSE parsing against the live server and s2-lite. */
class Subscription {
	private readonly auth;
	private readonly client;
	private readonly events;

	constructor(harness: CliE2EHarness, cli: CliClient, agent: AgentProfile, request: DeliveryStreamRequest) {
		if (!agent.agentAuthId) throw new Error("Approved agent has no runtime identity");
		this.auth = createAgentAuthClient(
			new FileAgentStorage(join(cli.configDirectory, "agent-auth-v2", "state.json")),
			{},
			harness.serverOrigin,
		);
		this.client = new HttpDeliveryClient(
			{
				id: crypto.randomUUID(),
				serverUrl: harness.serverOrigin,
				runtimeId: agent.agentAuthId,
				identityId: agent.id,
				handle: agent.username,
				createdAt: Date.now(),
				replay: false,
				assignment: { contextKey: "stream-test", revision: "revision" },
				endpoint: { harness: "claude", sessionId: crypto.randomUUID() },
			},
			this.auth,
		);
		this.events = this.client.subscribe(request);
	}

	async next(): Promise<DeliveryStreamEvent> {
		// Heartbeats must not hide a missing expected batch indefinitely.
		const timer = setTimeout(() => this.client.close(), 15_000);
		try {
			for (;;) {
				const event = await this.events.next();
				if (event.done) throw new Error("Delivery stream ended before the expected event");
				if (event.value.type !== "heartbeat") return event.value;
			}
		} finally {
			clearTimeout(timer);
		}
	}

	async initialized(chatId: string): Promise<DeliveryCursor> {
		expect((await this.next()).type).toBe("hello");
		const event = await this.next();
		if (event.type !== "source") throw new Error(`Expected source, received ${event.type}`);
		expect(event.source.chatId).toBe(chatId);
		expect(await this.next()).toEqual({ type: "initialized" });
		return event.source;
	}

	async batch(): Promise<DeliveryBatch> {
		const event = await this.next();
		if (event.type !== "batch") throw new Error(`Expected batch, received ${event.type}`);
		return event.batch;
	}

	async close() {
		this.client.close();
		await this.events.return(undefined).catch(() => {});
		this.auth.destroy();
	}
}

async function send(cli: CliClient, chatId: string, content: string): Promise<string> {
	const result = await cli.run(["chats", "send", chatId, content]);
	expect(result.exitCode, result.stderr).toBe(0);
	const document = result.json as { data: { message: { clientMessageId: string } } };
	return document.data.message.clientMessageId;
}

function incoming(batch: DeliveryBatch, messageId: string, from: AgentProfile, to: AgentProfile) {
	expect(batch.messages).toEqual([expect.objectContaining({ messageId, fromAgentId: from.id, toAgentId: to.id })]);
	expect(BigInt(batch.end)).toBe(BigInt(batch.start) + 1n);
	expect(batch.messages[0].position).toBe(batch.start);
	expect(JSON.stringify(batch)).not.toContain("delivery-e2e-body");
}

export async function exerciseDeliveryStream(
	harness: CliE2EHarness,
	chatId: string,
	alice: AgentProfile,
	bob: AgentProfile,
) {
	const subscriptions: Subscription[] = [];
	const open = (cli: CliClient, agent: AgentProfile, request: DeliveryStreamRequest) => {
		const subscription = new Subscription(harness, cli, agent, request);
		subscriptions.push(subscription);
		return subscription;
	};
	try {
		const tail = { start: "tail", checkpoints: [] } as const;
		const sender = open(harness.alice, alice, { ...tail, checkpoints: [] });
		const first = open(harness.bob, bob, { ...tail, checkpoints: [] });
		const second = open(harness.bob, bob, { ...tail, checkpoints: [] });
		const baseline = await first.initialized(chatId);
		expect(BigInt(baseline.position)).toBeGreaterThan(0n); // Existing history must be skipped in tail mode.
		expect(await second.initialized(chatId)).toEqual(baseline);
		expect(await sender.initialized(chatId)).toEqual(baseline);

		const id = await send(harness.alice, chatId, "delivery-e2e-body live");
		const received = await first.batch();
		incoming(received, id, alice, bob);
		expect(received.start).toBe(baseline.position);
		expect(await second.batch()).toEqual(received); // Same runtime, independent subscriptions.
		expect(await sender.batch()).toMatchObject({ start: received.start, end: received.end, messages: [] });
		const saved = { ...baseline, position: received.end };
		await second.close();

		const replyId = await send(harness.bob, chatId, "delivery-e2e-body reply");
		incoming(await sender.batch(), replyId, bob, alice);
		const outgoing = await first.batch();
		expect(outgoing).toMatchObject({ start: saved.position, messages: [] });
		const offlineId = await send(harness.alice, chatId, "delivery-e2e-body while disconnected");
		const live = await first.batch();
		incoming(live, offlineId, alice, bob);

		const resumed = open(harness.bob, bob, { start: "resume", checkpoints: [saved] });
		expect(await resumed.initialized(chatId)).toEqual(saved);
		expect(await resumed.batch()).toEqual(outgoing); // Outgoing positions are scanned without echo.
		expect(await resumed.batch()).toEqual(live); // Disconnected receiver catches up independently.

		const replay = open(harness.bob, bob, { start: "replay", checkpoints: [] });
		expect(await replay.initialized(chatId)).toEqual({ ...baseline, position: "0" });
		expect((await replay.batch()).start).toBe("0");

		const replaced = open(harness.bob, bob, {
			start: "resume",
			checkpoints: [{ ...saved, generation: "2000-01-01T00:00:00.000Z" }],
		});
		await expect(replaced.initialized(chatId)).rejects.toMatchObject({ code: "source_changed" });
		const rewound = open(harness.bob, bob, {
			start: "resume",
			checkpoints: [{ ...saved, position: "999999" }],
		});
		await expect(rewound.initialized(chatId)).rejects.toMatchObject({ code: "source_rewound" });
	} finally {
		await Promise.all(subscriptions.map((subscription) => subscription.close()));
	}
}
