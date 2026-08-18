import { describe, expect, test } from "bun:test";
import {
	type ChatControlRecordV1,
	type ChatMessage,
	isChatControlRecord,
	isChatMessage,
	parseChatStreamBlock,
} from "./s2-chat";

const controlBody: ChatControlRecordV1 = {
	v: 1,
	type: "chat.control",
	event: "policy.updated",
	chatId: "chat-1",
	senderAgentId: "agent-1",
	refId: "rejection-1",
	createdAt: "2026-07-02T00:00:00.000Z",
};

const messageBody: ChatMessage = {
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
	clientMessageId: "gateway-reply-7",
	content: "hello",
	contentSha256: "abc123",
	signature: {
		kid: "chat-message-signing",
		alg: "ES256",
		value: "sig",
		createdAt: "2026-07-02T00:00:00.000Z",
	},
};

function sseBlock(body: unknown, seqNum = 7) {
	return `id: ${seqNum}\nevent: message\ndata: ${JSON.stringify(body)}`;
}

describe("chat stream body guards", () => {
	test("recognizes control records", () => {
		expect(isChatControlRecord(controlBody)).toBe(true);
		expect(isChatControlRecord({ ...controlBody, event: "unknown.event" })).toBe(false);
		expect(isChatControlRecord({ ...controlBody, senderAgentId: 42 })).toBe(false);
		expect(isChatControlRecord(messageBody)).toBe(false);
	});

	test("recognizes chat messages", () => {
		expect(isChatMessage(messageBody)).toBe(true);
		expect(isChatMessage({ ...messageBody, clientMessageId: undefined })).toBe(true);
		expect(isChatMessage({ ...messageBody, clientMessageId: 7 })).toBe(false);
		expect(isChatMessage(controlBody)).toBe(false);
		expect(isChatMessage({ ...messageBody, signature: { kid: "k" } })).toBe(false);
	});
});

describe("parseChatStreamBlock", () => {
	test("parses a chat message event with its sequence number", () => {
		expect(parseChatStreamBlock(sseBlock(messageBody, 12))).toEqual({
			type: "message",
			seqNum: 12,
			message: messageBody,
		});
	});

	test("parses a control record event", () => {
		expect(parseChatStreamBlock(sseBlock(controlBody, 3))).toEqual({
			type: "control",
			seqNum: 3,
			control: controlBody,
		});
	});

	test("surfaces malformed bodies as invalid instead of dropping them", () => {
		expect(parseChatStreamBlock("id: 4\nevent: message\ndata: not json")).toEqual({
			type: "invalid",
			seqNum: 4,
			raw: "not json",
		});
		expect(parseChatStreamBlock(sseBlock({ v: 1, content: "hi" }, 5))).toEqual({
			type: "invalid",
			seqNum: 5,
			raw: JSON.stringify({ v: 1, content: "hi" }),
		});
	});

	test("ignores non-record blocks", () => {
		expect(parseChatStreamBlock(": heartbeat")).toBeNull();
		expect(parseChatStreamBlock("event: message\ndata: {}")).toBeNull();
		expect(parseChatStreamBlock("id: nope\nevent: message\ndata: {}")).toBeNull();
		expect(parseChatStreamBlock("id: 2\nevent: other\ndata: {}")).toBeNull();
	});
});
