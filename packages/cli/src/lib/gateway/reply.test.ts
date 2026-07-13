import { describe, expect, test } from "bun:test";
import { deliverGatewayReply, guardGatewayReplyForPersistence } from "./reply";
import type { GatewayPendingReply } from "./state";

const reply: GatewayPendingReply = {
	clientMessageId: "logical-reply-id",
	content: "hello",
	lastSeqNum: 12,
	sessionId: "session-1",
};

describe("deliverGatewayReply", () => {
	test("creates durable state only after the reply is guarded", async () => {
		const pending = await guardGatewayReplyForPersistence(
			{
				clientMessageId: "logical-reply-id",
				unguardedContent: "email me at person@example.com",
				lastSeqNum: 12,
				sessionId: "session-1",
			},
			async () => "email me at [REDACTED]",
		);

		expect(pending).toEqual({
			clientMessageId: "logical-reply-id",
			content: "email me at [REDACTED]",
			lastSeqNum: 12,
			sessionId: "session-1",
		});
	});

	test("keeps unguarded runner output out of durable state when guarding fails", async () => {
		const pending = await guardGatewayReplyForPersistence(
			{
				clientMessageId: "logical-reply-id",
				unguardedContent: "secret runner output",
				lastSeqNum: 12,
				sessionId: "session-1",
			},
			async () => null,
		);

		expect(pending).toBeNull();
	});

	test("reuses one client message id after an ambiguous first send", async () => {
		const ids: string[] = [];
		let calls = 0;
		const api = {
			sendChatMessage: async (_chatId: string, message: { clientMessageId: string }) => {
				ids.push(message.clientMessageId);
				calls += 1;
				if (calls === 1) throw new Error("connection closed after commit");
			},
		};
		expect(await deliverGatewayReply(api, "chat-1", reply, { retryDelayMs: 0 })).toBe(true);
		expect(ids).toEqual(["logical-reply-id", "logical-reply-id"]);
	});

	test("keeps a total send failure retryable", async () => {
		const ids: string[] = [];
		const api = {
			sendChatMessage: async (_chatId: string, message: { clientMessageId: string }) => {
				ids.push(message.clientMessageId);
				throw new Error("offline");
			},
		};
		expect(await deliverGatewayReply(api, "chat-1", reply, { retryDelayMs: 0 })).toBe(false);
		expect(ids).toEqual(["logical-reply-id", "logical-reply-id"]);
	});
});
