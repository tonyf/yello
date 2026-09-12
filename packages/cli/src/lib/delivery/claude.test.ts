import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClaudeAdapter } from "./claude";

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
