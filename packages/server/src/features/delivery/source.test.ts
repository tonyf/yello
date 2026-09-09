import { type S2Basin, S2Error } from "@s2-dev/streamstore";
import type { DeliveryCursor } from "@server/protocol/delivery";
import { describe, expect, it, vi } from "vitest";
import { sdkPosition } from "./errors";
import { describeSource, streamSource, validateSource } from "./source";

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
	const checkTail = vi.fn().mockResolvedValue({ tail: { seqNum: records.length } });
	const cancel = vi.fn();
	const readSession = vi.fn().mockImplementation(
		async () =>
			new ReadableStream({
				start(controller) {
					for (const record of records) controller.enqueue(record);
				},
				cancel,
			}),
	);
	const create = vi.fn().mockResolvedValue({});
	const basin = { streams: { list, create }, stream: () => ({ readSession, checkTail }) } as unknown as S2Basin;
	return { basin, list, checkTail, readSession, create, cancel };
}

describe("strict S2 read sessions", () => {
	it("follows canonical records and projects incoming references without copying bodies", async () => {
		const f = fixture([
			{ seqNum: 0, body: message(peerId) },
			{ seqNum: 1, body: message() },
		]);
		const events = streamSource(f.basin, identityId, cursor, signal);
		expect((await events.next()).value).toMatchObject({ start: "0", end: "1", messages: [] });
		const incoming = (await events.next()).value;
		expect(incoming).toMatchObject({ start: "1", end: "2", messages: [{ position: "1", messageId: "message-1" }] });
		expect(JSON.stringify(incoming)).not.toContain("private body");
		expect(f.readSession).toHaveBeenCalledWith({ start: { from: { seqNum: 0 }, clamp: false } }, { signal });
		await events.return(undefined);
		expect(f.cancel).toHaveBeenCalled();
	});
	it("provisions never-written chats during discovery, but never repairs missing saved sources", async () => {
		const f = fixture([]);
		f.list.mockResolvedValueOnce({ streams: [] });
		expect(await describeSource(f.basin, chatId, signal)).toEqual(cursor);
		expect(f.create).toHaveBeenCalledOnce();
		f.create.mockClear();
		f.list.mockResolvedValue({ streams: [] });
		await expect(validateSource(f.basin, cursor, signal)).rejects.toMatchObject({ code: "source_missing" });
		expect(f.create).not.toHaveBeenCalled();
	});
	it("detects replacement between the initial check and the first streamed record", async () => {
		const f = fixture();
		f.readSession.mockImplementationOnce(async () => {
			f.list.mockResolvedValue({ streams: [{ name: `chats/${chatId}`, createdAt: new Date() }] });
			return new ReadableStream({
				start(controller) {
					controller.enqueue({ seqNum: 0, body: message() });
				},
			});
		});
		await expect(streamSource(f.basin, identityId, cursor, signal).next()).rejects.toMatchObject({
			code: "source_changed",
		});
	});
	it.each([
		["gap", { seqNum: 1, body: message() }, "source_gap"],
		["invalid record", { seqNum: 0, body: "broken" }, "source_record_invalid"],
		["wrong chat", { seqNum: 0, body: message().replace(chatId, peerId) }, "source_record_invalid"],
	] as const)("rejects %s without advancing", async (_name, record, code) => {
		const f = fixture([record]);
		await expect(streamSource(f.basin, identityId, cursor, signal).next()).rejects.toMatchObject({ code });
	});
	it("rejects rewound and unsafe resume positions", async () => {
		const f = fixture();
		await expect(validateSource(f.basin, { ...cursor, position: "2" }, signal)).rejects.toMatchObject({
			code: "source_rewound",
		});
		expect(() => sdkPosition("9007199254740993")).toThrow("supported SDK range");
		expect(f.readSession).not.toHaveBeenCalled();
	});
	it("does not confuse similarly prefixed streams with this source", async () => {
		const f = fixture();
		f.list.mockResolvedValue({
			streams: [{ name: `chats/${chatId}/other`, createdAt: new Date(cursor.generation) }],
		});
		await expect(validateSource(f.basin, cursor, signal)).rejects.toMatchObject({ code: "source_missing" });
	});
	it("reports an upstream range error as terminal rather than retrying forever", async () => {
		const f = fixture();
		f.readSession.mockRejectedValue(new S2Error({ message: "Range unavailable", status: 416 }));
		await expect(streamSource(f.basin, identityId, cursor, signal).next()).rejects.toMatchObject({
			code: "source_gap",
			status: 410,
		});
	});
	it("advances through known control records without waking a native session", async () => {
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
		const stream = streamSource(f.basin, identityId, cursor, signal);
		expect((await stream.next()).value).toMatchObject({ end: "1", messages: [] });
		await stream.return(undefined);
	});
});
