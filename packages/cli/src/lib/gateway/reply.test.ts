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

	test("retries best-effort delivery after an ambiguous first send", async () => {
		const contents: string[] = [];
		let calls = 0;
		const api = {
			sendChatMessage: async (_chatId: string, message: { content: string }) => {
				contents.push(message.content);
				calls += 1;
				if (calls === 1) throw new Error("connection closed after commit");
			},
		};
		expect(await deliverGatewayReply(api, "chat-1", reply, { retryDelayMs: 0 })).toBe(true);
		expect(contents).toEqual(["hello", "hello"]);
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
