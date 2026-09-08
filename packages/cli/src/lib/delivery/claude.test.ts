import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClaudeAdapter, type ReceiptSelector } from "./claude";
import { DELIVERY_INSTRUCTIONS, deliveryContent } from "./envelope";
import type { Envelope, Probe } from "./types";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

const envelope: Envelope = {
	kind: "messages",
	assignmentRevision: "revision",
	id: "batch-1",
	receiverId: "00000000-0000-4000-8000-000000000001",
	identityId: "00000000-0000-4000-8000-000000000003",
	createdAt: 10_000,
	batch: {
		source: { chatId: "00000000-0000-4000-8000-00000000c0de", generation: "2026-09-07T00:00:00.000Z" },
		start: "0",
		end: "1",
		tail: "1",
		messages: [
			{
				position: "0",
				messageId: "message-1",
				fromAgentId: "00000000-0000-4000-8000-0000000000ee",
				toAgentId: "00000000-0000-4000-8000-000000000003",
				createdAt: "2026-09-07T00:00:00.000Z",
			},
		],
	},
};
const probe: Probe = {
	kind: "probe",
	id: "probe-1",
	receiverId: envelope.receiverId,
	identityId: envelope.identityId,
	createdAt: 10_000,
	assignmentRevision: "revision",
	connectionGeneration: "generation-1",
};
const selector = { batchId: envelope.id, receiverId: envelope.receiverId, revision: envelope.assignmentRevision };

async function claudeFixture(options: { connect?: boolean } = {}) {
	const state = { now: 10_000, closed: 0 };
	const reads: [string, ReceiptSelector][] = [];
	const acknowledged: [string, ReceiptSelector][] = [];
	const notifications: { jsonrpc?: string; method: string; params?: unknown }[] = [];
	const adapter = new ClaudeAdapter(
		{
			read: async (batchId, selector) => {
				reads.push([batchId, selector]);
				return { batchId, messages: ["hello"] };
			},
			acknowledge: async (batchId, selector) => {
				if (batchId !== envelope.id) throw new Error("Wrong receiver batch");
				acknowledged.push([batchId, selector]);
				return { acknowledged: true };
			},
			closed: () => {
				state.closed++;
			},
		},
		() => state.now,
	);
	const client = new Client({ name: "claude-test", version: "1" });
	client.fallbackNotificationHandler = async (message) => {
		notifications.push(message);
	};
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await adapter.attach(serverTransport);
	cleanup.push(() => adapter.close());
	if (options.connect !== false) {
		await client.connect(clientTransport);
		cleanup.push(() => client.close());
	}
	return { adapter, client, clientTransport, state, reads, acknowledged, notifications };
}

describe("capabilities", () => {
	test("declares the channel and tools with delivery instructions", async () => {
		const f = await claudeFixture();
		expect(f.client.getServerCapabilities()).toEqual({ experimental: { "claude/channel": {} }, tools: {} });
		expect(f.client.getInstructions()).toStartWith(DELIVERY_INSTRUCTIONS);
		expect(f.client.getInstructions()).toContain("acknowledge_batch");
		expect(await f.adapter.ready()).toBe(true);
		expect(f.adapter.connectionGeneration).toMatch(/^[0-9a-f-]{36}$/);
		expect(f.adapter.failed()).toBe(false);
	});
	test("is not ready and refuses submissions before Claude initializes", async () => {
		const f = await claudeFixture({ connect: false });
		expect(await f.adapter.ready()).toBe(false);
		expect(f.adapter.connectionGeneration).toBeUndefined();
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({
			code: "claude_not_initialized",
			disposition: "retry",
		});
		await f.client.connect(f.clientTransport);
		cleanup.push(() => f.client.close());
		expect(await f.adapter.ready()).toBe(true);
	});
});

describe("submit", () => {
	test("pushes a message batch as a channel notification with its content and receipt metadata", async () => {
		const f = await claudeFixture();
		f.state.now = 55_000;
		expect(await f.adapter.submit(envelope)).toEqual({ via: "claude", at: 55_000 });
		expect(f.notifications).toEqual([
			{
				jsonrpc: "2.0",
				method: "notifications/claude/channel",
				params: {
					content: deliveryContent(envelope),
					meta: {
						batch_id: "batch-1",
						receiver_id: envelope.receiverId,
						assignment_revision: "revision",
						chat_id: envelope.batch.source.chatId,
					},
				},
			},
		]);
		expect(
			JSON.parse(f.notifications[0]?.params ? (f.notifications[0].params as { content: string }).content : ""),
		).toMatchObject({
			type: "yello.delivery",
			batchId: "batch-1",
		});
		// Writing the notification is not a receipt.
		expect(f.acknowledged).toEqual([]);
	});
	test("pushes a readiness probe with its connection generation instead of a chat", async () => {
		const f = await claudeFixture();
		await f.adapter.submit(probe);
		expect(f.notifications[0]?.params).toEqual({
			content: deliveryContent(probe),
			meta: {
				batch_id: "probe-1",
				receiver_id: probe.receiverId,
				assignment_revision: "revision",
				connection_generation: "generation-1",
			},
		});
	});
	test("a failed channel write is a retryable transport failure", async () => {
		const f = await claudeFixture();
		f.adapter.server.notification = async () => {
			throw new Error("pipe broke");
		};
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({
			code: "claude_channel_closed",
			disposition: "retry",
			message: "Claude channel write failed: pipe broke",
		});
	});
});

describe("tools", () => {
	test("lists read_batch and acknowledge_batch with the receipt selector schema", async () => {
		const f = await claudeFixture();
		const tools = (await f.client.listTools()).tools;
		expect(tools.map((tool) => tool.name)).toEqual(["read_batch", "acknowledge_batch"]);
		for (const tool of tools) {
			expect(tool.inputSchema.required).toEqual(["batchId", "receiverId", "revision"]);
			expect(JSON.stringify(tool.inputSchema.properties?.revision)).toContain("assignmentRevision");
			expect(JSON.stringify(tool.inputSchema.properties?.connectionGeneration)).toContain(
				"Required for readiness probes",
			);
		}
		expect(tools[0]?.annotations).toEqual({ readOnlyHint: true });
		expect(tools[1]?.annotations).toEqual({ destructiveHint: false, idempotentHint: true });
	});
	test("routes read_batch and acknowledge_batch to the actions with their selector", async () => {
		const f = await claudeFixture();
		expect(await f.client.callTool({ name: "read_batch", arguments: selector })).toEqual({
			content: [{ type: "text", text: JSON.stringify({ batchId: envelope.id, messages: ["hello"] }) }],
		});
		expect(f.reads).toEqual([[envelope.id, selector]]);
		const probeSelector = { ...selector, batchId: envelope.id, connectionGeneration: "generation-1" };
		expect(await f.client.callTool({ name: "acknowledge_batch", arguments: probeSelector })).toEqual({
			content: [{ type: "text", text: JSON.stringify({ acknowledged: true }) }],
		});
		expect(f.acknowledged).toEqual([[envelope.id, probeSelector]]);
	});
	test.each([
		[
			"an action failure",
			{ name: "acknowledge_batch", arguments: { ...selector, batchId: "another-batch" } },
			"Wrong receiver batch",
		],
		["an unknown tool", { name: "resolve_batch", arguments: selector }, "Unknown Yello tool"],
		[
			"a missing batchId",
			{ name: "read_batch", arguments: { receiverId: selector.receiverId } },
			"A batchId is required",
		],
		[
			"an oversized batchId",
			{ name: "read_batch", arguments: { ...selector, batchId: "x".repeat(101) } },
			"A batchId is required",
		],
	])("reports %s as a tool error instead of a protocol error", async (_, call, message) => {
		const f = await claudeFixture();
		expect(await f.client.callTool(call)).toEqual({ isError: true, content: [{ type: "text", text: message }] });
		expect(f.acknowledged).toEqual([]);
	});
});

describe("close", () => {
	test("closing the adapter resets the generation and reports the closure", async () => {
		const f = await claudeFixture();
		await f.adapter.close();
		expect(f.adapter.connectionGeneration).toBeUndefined();
		expect(await f.adapter.ready()).toBe(false);
		// InMemoryTransport.close() closes its peer, which closes back into the initiator, so the initiating
		// side's onclose fires twice in this harness; a stdio transport fires it once.
		expect(f.state.closed).toBeGreaterThanOrEqual(1);
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({ code: "claude_not_initialized" });
	});
	test("Claude disconnecting reports the closure and stops submissions", async () => {
		const f = await claudeFixture();
		await f.client.close();
		expect(f.state.closed).toBe(1);
		expect(f.adapter.connectionGeneration).toBeUndefined();
		expect(await f.adapter.ready()).toBe(false);
		await expect(f.adapter.submit(envelope)).rejects.toMatchObject({
			code: "claude_not_initialized",
			disposition: "retry",
		});
	});
});
