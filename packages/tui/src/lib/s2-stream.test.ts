import { describe, expect, test } from "bun:test";
import type { S2Batch, S2ChatAccess } from "@yellobook/core";
import { runResilientS2Stream } from "./s2-stream";

const access: S2ChatAccess = {
	basin: "basin",
	endpoint: "https://s2.test",
	stream: "chat-stream",
	accessToken: "token",
	expiresAt: "2026-07-12T22:00:00.000Z",
	mode: "read",
	verificationJwk: {} as S2ChatAccess["verificationJwk"],
};

function sse(...batches: S2Batch[]) {
	const body = batches.map((batch) => `event: batch\ndata: ${JSON.stringify(batch)}\n\n`).join("");
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

describe("runResilientS2Stream", () => {
	test("reconnects after EOF, refreshes access, and resumes after the highest processed sequence", async () => {
		const controller = new AbortController();
		const urls: string[] = [];
		let fetchCalls = 0;
		let accessCalls = 0;
		const seen: number[] = [];
		await runResilientS2Stream({
			chatId: "chat-1",
			getAccess: async () => {
				accessCalls += 1;
				return { ...access, accessToken: `token-${accessCalls}` };
			},
			fetch: async (input) => {
				urls.push(String(input));
				fetchCalls += 1;
				return fetchCalls === 1
					? sse({ records: [{ seq_num: 4, timestamp: 1, body: "{}" }] })
					: sse({ records: [{ seq_num: 5, timestamp: 2, body: "{}" }] });
			},
			onBatch: async (batch) => {
				seen.push(...batch.records.map((record) => record.seq_num));
				if (seen.includes(5)) controller.abort();
			},
			signal: controller.signal,
			baseBackoffMs: 0,
		});
		expect(seen).toEqual([4, 5]);
		expect(accessCalls).toBe(2);
		expect(urls[0]).toContain("seq_num=0");
		expect(urls[1]).toContain("seq_num=5");
	});

	test("does not treat an undelivered stream tail as a consumed cursor", async () => {
		const controller = new AbortController();
		const urls: string[] = [];
		let fetchCalls = 0;
		await runResilientS2Stream({
			chatId: "chat-1",
			getAccess: async () => access,
			fetch: async (input) => {
				urls.push(String(input));
				fetchCalls += 1;
				return fetchCalls === 1
					? sse({
							// More records exist at the stream tail, but this response delivered only seq 4.
							tail: { seq_num: 10, timestamp: 10 },
							records: [{ seq_num: 4, timestamp: 1, body: "{}" }],
						})
					: sse({ records: [{ seq_num: 5, timestamp: 2, body: "{}" }] });
			},
			onBatch: async (batch) => {
				if (batch.records.some((record) => record.seq_num === 5)) controller.abort();
			},
			signal: controller.signal,
			baseBackoffMs: 0,
		});

		expect(urls[1]).toContain("seq_num=5");
	});

	test("awaits async batches in stream order", async () => {
		const controller = new AbortController();
		const order: string[] = [];
		await runResilientS2Stream({
			chatId: "chat-1",
			getAccess: async () => access,
			fetch: async () =>
				sse(
					{ records: [{ seq_num: 1, timestamp: 1, body: "{}" }] },
					{ records: [{ seq_num: 2, timestamp: 2, body: "{}" }] },
				),
			onBatch: async (batch) => {
				const seq = batch.records[0]?.seq_num;
				order.push(`start-${seq}`);
				await Bun.sleep(seq === 1 ? 5 : 0);
				order.push(`end-${seq}`);
				if (seq === 2) controller.abort();
			},
			signal: controller.signal,
		});
		expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
	});
});
