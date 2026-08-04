import { type ChatMessageRecord, getChatMessageSigningPayload } from "@server/features/chat/chat-message";
import { appendJsonRecord, chatStreamName } from "@server/infra/s2";
import { describe, expect, test, vi } from "vitest";

const message: ChatMessageRecord = {
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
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
	test("appends one sequence-only JSON record to the prefixed chat stream", async () => {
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

	test("signing binds both participants without a caller message id", () => {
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
});
