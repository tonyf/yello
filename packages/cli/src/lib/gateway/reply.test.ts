import { describe, expect, test } from "bun:test";
import { deliverGatewayReply } from "./reply";
import type { GatewayPendingReply } from "./state";

const reply: GatewayPendingReply = {
	clientMessageId: "logical-reply-id",
	content: "hello",
	guarded: true,
	lastSeqNum: 12,
	sessionId: "session-1",
};

describe("deliverGatewayReply", () => {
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
