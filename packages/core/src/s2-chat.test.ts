import { describe, expect, test } from "bun:test";
import {
	buildChatControlAppendPayload,
	type ChatControlRecordV1,
	getS2RecordHeader,
	isChatControlS2Record,
	parseChatControlRecord,
	type S2Record,
} from "./s2-chat";

const controlBody: ChatControlRecordV1 = {
	v: 1,
	type: "chat.control",
	event: "rejection.recorded",
	chatId: "chat-1",
	organizationId: "org-1",
	senderUserId: "user-1",
	refId: "rejection-1",
	createdAt: "2026-07-02T00:00:00.000Z",
};

function record(body: unknown, headers?: string[][]): S2Record {
	return { seq_num: 7, timestamp: 1_751_414_400_000, body: JSON.stringify(body), headers };
}

describe("chat control records", () => {
	test("classifies by the type header when present", () => {
		expect(isChatControlS2Record(record(controlBody, [["type", "chat.control"]]))).toBe(true);
		expect(isChatControlS2Record(record({ v: 1, content: "hi" }, [["type", "chat.message"]]))).toBe(false);
	});

	test("falls back to body sniffing when headers are missing", () => {
		expect(isChatControlS2Record(record(controlBody))).toBe(true);
		expect(isChatControlS2Record(record({ v: 1, content: "hi" }))).toBe(false);
		expect(isChatControlS2Record({ seq_num: 1, timestamp: 0, body: "not json" })).toBe(false);
	});

	test("parses a well-formed control record with stream position", () => {
		const parsed = parseChatControlRecord(record(controlBody));
		expect(parsed).toEqual({ ...controlBody, seqNum: 7, timestamp: 1_751_414_400_000 });
	});

	test("returns null for malformed or unknown-event control bodies", () => {
		expect(parseChatControlRecord(record({ ...controlBody, event: "unknown.event" }))).toBeNull();
		expect(parseChatControlRecord(record({ ...controlBody, senderUserId: 42 }))).toBeNull();
		expect(parseChatControlRecord({ seq_num: 1, timestamp: 0, body: "not json" })).toBeNull();
	});

	test("append payload carries the control type header and no content fields", () => {
		const payload = buildChatControlAppendPayload(controlBody);
		expect(payload.records).toHaveLength(1);
		const appended = payload.records[0];
		expect(appended?.headers).toContainEqual(["type", "chat.control"]);
		expect(appended?.timestamp).toBe(Date.parse(controlBody.createdAt));
		const body = JSON.parse(appended?.body ?? "{}") as Record<string, unknown>;
		expect(body).not.toHaveProperty("content");
		expect(body.refId).toBe("rejection-1");
	});

	test("reads a named record header", () => {
		const rec = record(controlBody, [
			["type", "chat.control"],
			["chat-id", "chat-1"],
		]);
		expect(getS2RecordHeader(rec, "chat-id")).toBe("chat-1");
		expect(getS2RecordHeader(rec, "missing")).toBeUndefined();
	});
});
