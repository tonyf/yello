import {
	encodeConversationCursor,
	newDirectionalLayout,
	type PositionedRecord,
	type Receipt,
} from "@yellobook/server/directional-protocol";
import { describe, expect, it } from "vitest";
import { acknowledged, cursorHasUnread, mergeReceipt, messageKey } from "./chat-stream";

const chatId = crypto.randomUUID(),
	a = crypto.randomUUID(),
	b = crypto.randomUUID();

const layout = newDirectionalLayout(chatId, a, b);

const cursor = (left: string, right: string) =>
	encodeConversationCursor({
		v: 2,
		chatId,
		fromAgentId: null,
		directions: layout.directions.map((d, i) => ({ ...d, position: i ? right : left, tail: "100" })),
	});

describe("directional conversation identity", () => {
	it("does not confuse equal positions in different streams", () => {
		const entry: PositionedRecord = {
			direction: layout.directions[0],
			position: "4",
			timestamp: new Date().toISOString(),
			record: null,
		};

		expect(messageKey(entry)).not.toBe(messageKey({ ...entry, direction: layout.directions[1] }));
	});
	it("tracks both directions independently", () => {
		expect(cursorHasUnread(cursor("5", "3"), cursor("5", "2"))).toBe(true);
		expect(cursorHasUnread(cursor("5", "2"), cursor("5", "2"))).toBe(false);
	});
	it("uses exclusive receipt coordinates and generation", () => {
		const entry = {
			streamId: layout.directions[0].streamId,
			generation: layout.directions[0].generation,
			position: "4",
		};

		const receipt = { peerStreamId: entry.streamId, peerGeneration: entry.generation, nextPosition: "4" } as Receipt;
		expect(acknowledged(entry, [receipt])).toBe(false);
		expect(acknowledged(entry, [{ ...receipt, nextPosition: "5" }])).toBe(true);
		expect(acknowledged(entry, [{ ...receipt, nextPosition: "5", peerGeneration: crypto.randomUUID() }])).toBe(false);
	});
});

it("receipt maxima are independent for each author and peer generation", () => {
	const prior = {
		authorAgentId: a,
		peerStreamId: "peer",
		peerGeneration: layout.directions[1].generation,
		nextPosition: "12",
	} as Receipt;

	const nextGeneration = { ...prior, peerGeneration: crypto.randomUUID(), nextPosition: "1" };
	const receipts = mergeReceipt([prior], nextGeneration);
	expect(receipts).toEqual([prior, nextGeneration]);
	expect(mergeReceipt(receipts, { ...prior, nextPosition: "4" })).toEqual(receipts);
	expect(mergeReceipt(receipts, { ...prior, nextPosition: "13" })).toContainEqual({ ...prior, nextPosition: "13" });
});
