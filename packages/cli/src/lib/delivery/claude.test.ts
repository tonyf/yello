import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClaudeAdapter } from "./claude";
import { DeliveryStream } from "./stream";

test("Claude notification success cannot invoke ACK; explicit tool validates the same receipt handle", async () => {
	const calls: unknown[] = [];

	const adapter = new ClaudeAdapter({
		read: async (input) => ({
			id: input.batch,
			handle: input.receipt,
			start: "0",
			end: "0",
			messages: [],
			presented: true,
			attempts: 1,
			lastAttempt: null,
		}),
		acknowledge: async (input) => {
			calls.push(input);

			return { acknowledged: true };
		},
		closed: () => {},
	});

	const client = new Client({ name: "test-harness", version: "1" });
	let changes = 0;

	const unsubscribe = adapter.onReadinessChange(() => {
		changes++;
	});

	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([adapter.attach(serverTransport), client.connect(clientTransport)]);

	try {
		expect(await adapter.ready()).toBe(true);
		expect(changes).toBe(1);
		expect(
			await adapter.submit({
				kind: "message",
				chatId: crypto.randomUUID(),
				receiverId: "context",
				batchId: "batch",
				receipt: crypto.randomUUID(),
				peerId: crypto.randomUUID(),
				messages: [],
				ack: "yello delivery ack",
				content: "external input",
			}),
		).toEqual({ kind: "success" });
		expect(calls).toHaveLength(0);

		const input = {
			chat: crypto.randomUUID(),
			batch: "batch",
			receipt: crypto.randomUUID(),
			reply: "reply with ACK",
		};

		const result = await client.callTool({ name: "acknowledge_batch", arguments: input });
		expect(result.isError).not.toBe(true);
		expect(calls).toEqual([input]);

		const invalid = await client.callTool({
			name: "acknowledge_batch",
			arguments: { ...input, arbitraryPosition: "100" },
		});

		expect(invalid.isError).toBe(true);
		expect(calls).toHaveLength(1);
	} finally {
		unsubscribe();
		await client.close();
		await adapter.close();
	}

	expect(changes).toBe(1);
});

test("an attached Monitor stream is the presentation path and the channel remains the fallback", async () => {
	const stream = new DeliveryStream(() => ({
		handle: "alice/helper",
		selection: "all",
		pending: 0,
		peerHandle: () => "bob/codex",
	}));

	stream.listen();

	const adapter = new ClaudeAdapter(
		{ read: async () => ({}) as never, acknowledge: async () => ({ acknowledged: true }), closed: () => {} },
		stream,
	);

	const changes: boolean[] = [];
	const unsubscribe = adapter.onReadinessChange(() => void changes.push(stream.attached));
	const client = new Client({ name: "test-harness", version: "1" });
	const notifications: unknown[] = [];
	client.fallbackNotificationHandler = async (notification) => void notifications.push(notification);
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();

	try {
		// The stream alone makes the adapter ready before the MCP channel initializes.
		expect(await adapter.ready()).toBe(false);
		const ticket = stream.ticket();
		const socket = new WebSocket(ticket.url, ticket.protocols);
		const frames: string[] = [];
		socket.addEventListener("message", (event) => void frames.push(String(event.data)));
		await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
		await Bun.sleep(20);
		expect(await adapter.ready()).toBe(true);
		expect(changes).toEqual([true]);

		await Promise.all([adapter.attach(serverTransport), client.connect(clientTransport)]);

		const presentation = {
			kind: "message" as const,
			chatId: crypto.randomUUID(),
			receiverId: "context",
			batchId: "batch",
			receipt: "receipt",
			peerId: "peer",
			messages: [{ at: "t", content: "hello" }],
			ack: "yello delivery ack",
			content: "channel envelope",
		};

		expect(await adapter.submit(presentation)).toEqual({ kind: "success" });
		await Bun.sleep(20);
		expect(frames.some((frame) => frame.startsWith("YELLO batch"))).toBe(true);
		expect(notifications).toHaveLength(0);

		socket.close();
		await Bun.sleep(20);
		expect(stream.attached).toBe(false);
		expect(await adapter.submit(presentation)).toEqual({ kind: "success" });
		await Bun.sleep(20);
		expect(notifications).toHaveLength(1);
	} finally {
		unsubscribe();
		await client.close();
		await adapter.close();
		await stream.close();
	}
});

test("canceling a Claude reply tool passes its abort signal to delivery", async () => {
	const started = Promise.withResolvers<AbortSignal>();
	const aborted = Promise.withResolvers<void>();

	const adapter = new ClaudeAdapter({
		read: async () => ({ acknowledged: true }),
		acknowledge: async (_input, signal) => {
			if (!signal) throw new Error("Missing request signal");
			started.resolve(signal);
			await new Promise<void>((resolve) =>
				signal.addEventListener(
					"abort",
					() => {
						aborted.resolve();
						resolve();
					},
					{ once: true },
				),
			);
			signal.throwIfAborted();

			return { acknowledged: true };
		},
		closed() {},
	});

	const client = new Client({ name: "test-harness", version: "1" });
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([adapter.attach(serverTransport), client.connect(clientTransport)]);

	try {
		const cancel = new AbortController();

		const request = client.callTool(
			{
				name: "acknowledge_batch",
				arguments: { chat: crypto.randomUUID(), batch: "batch", receipt: "receipt", reply: "candidate" },
			},
			undefined,
			{ signal: cancel.signal },
		);

		const rejected = request.catch((error: Error) => error);
		const signal = await started.promise;
		cancel.abort();
		expect(await rejected).toBeInstanceOf(Error);
		await aborted.promise;
		expect(signal.aborted).toBe(true);
	} finally {
		await client.close();
		await adapter.close();
	}
});
