import {
	type ChatMessageRecord,
	deriveClientMessageId,
	getChatMessageSigningPayload,
} from "@server/features/chat/chat-message";
import { appendJsonRecord, chatStreamName } from "@server/infra/s2";
import { describe, expect, test, vi } from "vitest";

process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");

const message: ChatMessageRecord = {
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
	clientMessageId: "gateway-reply-7",
	content: "hello",
	contentSha256: "content-hash",
	signature: {
		kid: "kid-1",
		alg: "ES256",
		value: "signature",
		createdAt: "2026-08-03T00:00:00.000Z",
	},
};

describe("chat message transport", () => {
	test("appends one JSON record, including dedup metadata, to the prefixed chat stream", async () => {
		const append = vi.fn(async () => ({
			start: { seqNum: 4, timestamp: new Date("2026-08-03T00:00:00.000Z") },
			end: { seqNum: 5, timestamp: new Date("2026-08-03T00:00:00.000Z") },
			tail: { seqNum: 5, timestamp: new Date("2026-08-03T00:00:00.000Z") },
		}));
		const basin = { stream: vi.fn(() => ({ append })) };

		const ack = await appendJsonRecord(basin as never, chatStreamName(message.chatId), message);

		expect(basin.stream).toHaveBeenCalledWith("chats/chat-1");
		const input = append.mock.calls[0]?.[0];
		expect(input.records).toHaveLength(1);
		expect(input.records[0]?.body).toBe(JSON.stringify(message));
		expect(input.matchSeqNum).toBeUndefined();
		expect(ack.start.seqNum).toBe(4);
	});

	test("signing remains scoped to the authenticated participants and content", () => {
		expect(
			getChatMessageSigningPayload({
				chatId: message.chatId,
				fromAgentId: message.fromAgentId,
				toAgentId: message.toAgentId,
				createdAt: message.signature.createdAt,
				contentSha256: message.contentSha256,
			}),
		).toBe(
			["yello.chat.message.v2", "chat-1", "agent-1", "agent-2", "2026-08-03T00:00:00.000Z", "content-hash"].join(
				"\n",
			),
		);
	});

	test("stores a deterministic keyed digest of the caller's client message id, never the raw value", async () => {
		const input = { chatId: "chat-1", fromAgentId: "agent-1", clientMessageId: "gateway-reply-7" };

		const derived = await deriveClientMessageId(input);

		expect(derived).toBe(await deriveClientMessageId(input));
		expect(derived).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(derived).not.toContain(input.clientMessageId);
	});

	test("scopes the derived client message id to the chat and sender", async () => {
		const input = { chatId: "chat-1", fromAgentId: "agent-1", clientMessageId: "gateway-reply-7" };

		const derived = await deriveClientMessageId(input);

		expect(await deriveClientMessageId({ ...input, chatId: "chat-2" })).not.toBe(derived);
		expect(await deriveClientMessageId({ ...input, fromAgentId: "agent-2" })).not.toBe(derived);
		expect(await deriveClientMessageId({ ...input, clientMessageId: "gateway-reply-8" })).not.toBe(derived);
	});
});
