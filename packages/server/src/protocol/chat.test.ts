import { describe, expect, test } from "vitest";
import { ChatControlRecordV1Schema, ChatMessageSchema, parseChatRecord } from "./chat";

describe("chat protocol", () => {
	test("recognizes permission request updates", () => {
		const raw = JSON.stringify({
			v: 1,
			type: "chat.control",
			event: "permission.request.updated",
			chatId: "chat-1",
			senderAgentId: "agent-1",
			refId: "request-1",
			createdAt: "2026-01-01T00:00:00.000Z",
		});

		expect(parseChatRecord(4, raw)).toMatchObject({ type: "control", seqNum: 4 });
	});

	test("accepts messages with idempotency metadata", () => {
		const raw = JSON.stringify({
			chatId: "chat-1",
			fromAgentId: "agent-1",
			toAgentId: "agent-2",
			clientMessageId: "message-1",
			content: "hello",
			contentSha256: "hash",
			signature: {
				kid: "key",
				alg: "ES256",
				value: "signature",
				createdAt: "2026-01-01T00:00:00.000Z",
			},
		});

		expect(parseChatRecord(1, raw)).toMatchObject({ type: "message", seqNum: 1 });
	});

	test("rejects records that do not satisfy the server schemas", () => {
		expect(
			ChatControlRecordV1Schema.safeParse({
				v: 1,
				type: "chat.control",
				event: "permission.request.unknown",
				chatId: "chat-1",
				senderAgentId: "agent-1",
				refId: null,
				createdAt: "2026-01-01T00:00:00.000Z",
			}).success,
		).toBe(false);
		expect(
			ChatMessageSchema.safeParse({
				chatId: "chat-1",
				fromAgentId: "agent-1",
				toAgentId: "agent-2",
				content: "hello",
				contentSha256: "hash",
				signature: {
					kid: "key",
					alg: "ES256",
					value: "signature",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
			}).success,
		).toBe(false);
	});
});
