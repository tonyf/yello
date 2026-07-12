import { describe, expect, test } from "bun:test";
import { getOrCreatePendingChatSend } from "./pending-send";

describe("pending chat sends", () => {
	test("reuses guarded content and the client message id after an ambiguous failure", async () => {
		let prepareCount = 0;
		const prepareContent = async (content: string) => {
			prepareCount += 1;
			return `guarded:${content}`;
		};

		const first = await getOrCreatePendingChatSend(null, {
			chatId: "chat-1",
			sourceContent: "hello",
			prepareContent,
			createId: () => "message-1",
		});
		const retry = await getOrCreatePendingChatSend(first, {
			chatId: "chat-1",
			sourceContent: "hello",
			prepareContent,
			createId: () => "message-2",
		});

		expect(retry).toBe(first);
		expect(retry.clientMessageId).toBe("message-1");
		expect(retry.content).toBe("guarded:hello");
		expect(prepareCount).toBe(1);
	});

	test("creates a new intent after the draft or chat changes", async () => {
		const prepareContent = async (content: string) => content;
		const first = await getOrCreatePendingChatSend(null, {
			chatId: "chat-1",
			sourceContent: "hello",
			prepareContent,
			createId: () => "message-1",
		});
		const edited = await getOrCreatePendingChatSend(first, {
			chatId: "chat-1",
			sourceContent: "hello again",
			prepareContent,
			createId: () => "message-2",
		});
		const otherChat = await getOrCreatePendingChatSend(edited, {
			chatId: "chat-2",
			sourceContent: "hello again",
			prepareContent,
			createId: () => "message-3",
		});

		expect(edited.clientMessageId).toBe("message-2");
		expect(otherChat.clientMessageId).toBe("message-3");
	});
});
