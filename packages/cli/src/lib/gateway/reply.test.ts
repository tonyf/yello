import { describe, expect, test } from "bun:test";
import { deliverGatewayReply, guardGatewayReplyForPersistence } from "./reply";
import type { GatewayPendingReply } from "./state";

const reply: GatewayPendingReply = {
	content: "hello",
	lastSeqNum: 12,
	sessionId: "session-1",
};

describe("deliverGatewayReply", () => {
	test("creates durable state only after the reply is guarded", async () => {
		const pending = await guardGatewayReplyForPersistence(
			{
				unguardedContent: "email me at person@example.com",
				lastSeqNum: 12,
				sessionId: "session-1",
			},
			async () => "email me at [REDACTED]",
		);

		expect(pending).toEqual({
			content: "email me at [REDACTED]",
			lastSeqNum: 12,
			sessionId: "session-1",
		});
	});

	test("keeps unguarded runner output out of durable state when guarding fails", async () => {
		const pending = await guardGatewayReplyForPersistence(
			{
				unguardedContent: "secret runner output",
				lastSeqNum: 12,
				sessionId: "session-1",
			},
			async () => null,
		);

		expect(pending).toBeNull();
	});

	test("retries after an ambiguous first send with the same stable message id", async () => {
		const sends: Array<{ content: string; clientMessageId?: string }> = [];
		let calls = 0;
		const api = {
			sendChatMessage: async (_chatId: string, message: { content: string; clientMessageId?: string }) => {
				sends.push(message);
				calls += 1;
				if (calls === 1) throw new Error("connection closed after commit");
			},
		};
		expect(await deliverGatewayReply(api, "chat-1", reply, { retryDelayMs: 0 })).toBe(true);
		expect(sends.map((send) => send.content)).toEqual(["hello", "hello"]);
		// The id is derived from the inbound batch position, so the retry (and any
		// post-crash redelivery of the same pendingReply) remains logically identifiable.
		expect(new Set(sends.map((send) => send.clientMessageId))).toEqual(
			new Set([`gateway-reply-${reply.lastSeqNum}`]),
		);
	});

	test("keeps a total send failure retryable", async () => {
		const contents: string[] = [];
		const api = {
			sendChatMessage: async (_chatId: string, message: { content: string }) => {
				contents.push(message.content);
				throw new Error("offline");
			},
		};
		expect(await deliverGatewayReply(api, "chat-1", reply, { retryDelayMs: 0 })).toBe(false);
		expect(contents).toEqual(["hello", "hello"]);
	});
});
