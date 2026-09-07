import type { S2Basin } from "@s2-dev/streamstore";
import type { DeliveryCursor } from "@server/protocol/delivery";
import { describe, expect, it, vi } from "vitest";
import { sdkPosition } from "./errors";
import { describeSource, readSource } from "./source";

const chatId = "20000000-0000-4000-8000-000000000001";
const identityId = "30000000-0000-4000-8000-000000000001";
const peerId = "30000000-0000-4000-8000-000000000002";
const cursor: DeliveryCursor = { chatId, generation: "2026-09-07T00:00:00.000Z", position: "0" };
const signal = new AbortController().signal;
const message = (toAgentId = identityId) =>
	JSON.stringify({
		chatId,
		fromAgentId: peerId,
		toAgentId,
		clientMessageId: "message-1",
		content: "private body",
		contentSha256: "hash",
		signature: { kid: "key", alg: "ES256", value: "signature", createdAt: "2026-09-07T01:00:00.000Z" },
	});
function fixture(records = [{ seqNum: 0, body: message() }]) {
	const list = vi
		.fn()
		.mockResolvedValue({ streams: [{ name: `chats/${chatId}`, createdAt: new Date(cursor.generation) }] });
	const read = vi.fn().mockResolvedValue({ records, tail: { seqNum: records.length } });
	const checkTail = vi.fn().mockResolvedValue({ tail: { seqNum: records.length } });
	const create = vi.fn().mockResolvedValue({});
	const basin = { streams: { list, create }, stream: () => ({ read, checkTail }) } as unknown as S2Basin;
	return { basin, list, read, checkTail, create };
}

describe("bounded S2 delivery projection", () => {
	it("emits incoming references without copying message bodies into the receiver journal", async () => {
		const f = fixture([
			{ seqNum: 0, body: message(peerId) },
			{ seqNum: 1, body: message() },
		]);
		const result = await readSource(f.basin, identityId, cursor, signal);
		expect(result).toMatchObject({
			start: "0",
			end: "2",
			tail: "2",
			messages: [{ position: "1", messageId: "message-1" }],
		});
		expect(result.messages).toHaveLength(1);
		expect(JSON.stringify(result)).not.toContain("private body");
		expect(f.read).toHaveBeenCalledWith(
			{
				start: { from: { seqNum: 0 }, clamp: false },
				stop: { limits: { count: 32, bytes: 1024 * 1024 }, waitSecs: 0 },
			},
			{ signal },
		);
	});

	it("does not mutate a shared cursor when different receivers read the same range", async () => {
		const f = fixture();
		const [a, b] = await Promise.all([
			readSource(f.basin, identityId, cursor, signal),
			readSource(f.basin, identityId, cursor, signal),
		]);
		expect(a).toEqual(b);
		expect(cursor.position).toBe("0");
	});

	it("uses the actual stream creation timestamp and provisions never-written chats", async () => {
		const f = fixture([]);
		f.list.mockResolvedValueOnce({ streams: [] });
		expect(await describeSource(f.basin, chatId, signal)).toEqual(cursor);
		expect(f.create).toHaveBeenCalledWith({ stream: `chats/${chatId}` }, { signal });
	});

	it("detects stream replacement during a read", async () => {
		const f = fixture();
		f.list
			.mockResolvedValueOnce({ streams: [{ name: `chats/${chatId}`, createdAt: new Date(cursor.generation) }] })
			.mockResolvedValueOnce({ streams: [{ name: `chats/${chatId}`, createdAt: new Date() }] });
		await expect(readSource(f.basin, identityId, cursor, signal)).rejects.toMatchObject({ code: "source_changed" });
	});

	it("does not treat a similarly prefixed chat stream as the requested source", async () => {
		const f = fixture();
		f.list.mockResolvedValue({
			streams: [{ name: `chats/${chatId}/other`, createdAt: new Date(cursor.generation) }],
		});
		await expect(readSource(f.basin, identityId, cursor, signal)).rejects.toMatchObject({ code: "source_missing" });
	});

	it.each([
		["gap", [{ seqNum: 1, body: message() }], "source_gap"],
		["invalid record", [{ seqNum: 0, body: "broken" }], "source_record_invalid"],
		["wrong chat", [{ seqNum: 0, body: message().replace(chatId, peerId) }], "source_record_invalid"],
	] as const)("rejects %s without advancing", async (_label, records, code) => {
		const f = fixture([...records]);
		await expect(readSource(f.basin, identityId, cursor, signal)).rejects.toMatchObject({ code });
	});

	it("rejects a checkpoint beyond the tail and unsafe SDK positions", async () => {
		const f = fixture();
		await expect(readSource(f.basin, identityId, { ...cursor, position: "2" }, signal)).rejects.toMatchObject({
			code: "source_rewound",
		});
		expect(() => sdkPosition("9007199254740993")).toThrow("supported SDK range");
		expect(() => sdkPosition(Number.MAX_SAFE_INTEGER + 1)).toThrow();
	});

	it("advances through known control records without waking the native session", async () => {
		const f = fixture([
			{
				seqNum: 0,
				body: JSON.stringify({
					v: 1,
					type: "chat.control",
					event: "policy.updated",
					chatId,
					senderAgentId: peerId,
					refId: null,
					createdAt: cursor.generation,
				}),
			},
		]);
		expect(await readSource(f.basin, identityId, cursor, signal)).toMatchObject({ end: "1", messages: [] });
	});
});
