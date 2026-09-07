import { HTTPException } from "hono/http-exception";
import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {} }));

import { MemoryStream } from "@server/features/streams/testing";
import { createAgentEventStream } from "./stream";

const source = {
	kind: "chat" as const,
	id: "30000000-0000-4000-8000-000000000001",
	generation: "60000000-0000-4000-8000-000000000001",
};
const caller = {
	agentId: "20000000-0000-4000-8000-000000000002",
	userId: "10000000-0000-4000-8000-000000000001",
	chats: true,
	swarms: true,
};
function message(n: number, recipient = caller.agentId) {
	return JSON.stringify({
		chatId: source.id,
		fromAgentId: "sender",
		toAgentId: recipient,
		clientMessageId: `message-${n}`,
		content: "Private content must not enter a delivery frame",
		contentSha256: "test",
		signature: { kid: "test", alg: "ES256", value: "test", createdAt: new Date().toISOString() },
	});
}
function page(data: Uint8Array | undefined) {
	const text = new TextDecoder().decode(data);
	return JSON.parse(text.split("data: ")[1] ?? "{}");
}
describe("S2 gateway streams", () => {
	it("rechecks revocation after reading rows and before emitting a page", async () => {
		const log = new MemoryStream();
		await log.append(message(0), "0");
		let allowed = true;
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: new AbortController().signal,
			batchMs: 0,
			follow: async function* () {
				allowed = false;
				yield* log.rows;
			},
			authorize: async () => {
				if (!allowed) throw new HTTPException(403);
				return caller;
			},
		}).getReader();
		expect(page((await reader.read()).value)).toMatchObject({ error: { code: "event_access_denied" } });
		expect((await reader.read()).done).toBe(true);
	});
	it("batches canonical references with bounded read-ahead and preserves filtered positions", async () => {
		const log = new MemoryStream();
		for (let i = 0; i < 110; i++) await log.append(message(i, i % 2 ? caller.agentId : "sender"), String(i));
		const follow = vi.fn((from, signal) => log.follow(from, signal));
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: new AbortController().signal,
			follow,
			authorize: async () => caller,
		}).getReader();
		const first = page((await reader.read()).value);
		expect(first).toMatchObject({ version: 2, fromSeqNum: "0", nextSeqNum: "100", hasMore: true });
		expect(first.events).toHaveLength(50);
		expect(JSON.stringify(first)).not.toContain("Private content");
		const second = page((await reader.read()).value);
		expect(second.nextSeqNum).toBe("110");
		await reader.cancel();
	});
	it("checks authorization during an idle follow and closes after revocation", async () => {
		const log = new MemoryStream();
		let allowed = true;
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: new AbortController().signal,
			follow: (from, signal) => log.follow(from, signal),
			revalidateMs: 1,
			authorize: async () => {
				if (!allowed) throw new HTTPException(403);
				return caller;
			},
		}).getReader();
		expect(page((await reader.read()).value).nextSeqNum).toBe("0");
		allowed = false;
		expect(page((await reader.read()).value)).toMatchObject({
			error: { code: "event_access_denied", retryable: false },
		});
		expect((await reader.read()).done).toBe(true);
	});
	it("cancels an idle S2 follow promptly", async () => {
		const log = new MemoryStream(),
			abort = new AbortController();
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: abort.signal,
			follow: (from, signal) => log.follow(from, signal),
			authorize: async () => caller,
		}).getReader();
		const waiting = reader.read();
		abort.abort();
		expect((await waiting).done).toBe(true);
	});
	it("never advances beyond an unknown record", async () => {
		const log = new MemoryStream();
		await log.append('{"version":99}', "0");
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: new AbortController().signal,
			follow: (from, signal) => log.follow(from, signal),
			batchMs: 1,
			authorize: async () => caller,
		}).getReader();
		expect(page((await reader.read()).value)).toMatchObject({
			error: { code: "stream_format_error", retryable: false },
		});
		expect((await reader.read()).done).toBe(true);
	});
});

it("marks a byte-limited batch as incomplete even below the record limit", async () => {
	const log = new MemoryStream();
	for (let i = 0; i < 20; i++) {
		const value = JSON.parse(message(i));
		value.content = "x".repeat(100000);
		await log.append(JSON.stringify(value), String(i));
	}
	const reader = createAgentEventStream({
		source,
		after: "0",
		signal: new AbortController().signal,
		follow: (from, signal) => log.follow(from, signal),
		authorize: async () => caller,
		batchMs: 1000,
	}).getReader();
	const first = page((await reader.read()).value);
	expect(first.events.length).toBeLessThan(20);
	expect(first.hasMore).toBe(true);
	await reader.cancel();
});
