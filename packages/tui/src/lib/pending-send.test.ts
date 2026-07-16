import { describe, expect, test } from "bun:test";
import { getOrCreatePendingChatSend, pendingChatSendKey } from "./pending-send";

describe("pending chat sends", () => {
	test("reuses guarded content and the client message id after an ambiguous failure", async () => {
		let prepareCount = 0;
		const prepareContent = async (content: string) => {
			prepareCount += 1;
			return `guarded:${content}`;
		};

		const first = await getOrCreatePendingChatSend(null, {
			chatId: "chat-1",
			participantUserId: "agent-1",
			sourceContent: "hello",
			prepareContent,
			createId: () => "message-1",
		});
		const retry = await getOrCreatePendingChatSend(first, {
			chatId: "chat-1",
			participantUserId: "agent-1",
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
			participantUserId: "agent-1",
			sourceContent: "hello",
			prepareContent,
			createId: () => "message-1",
		});
		const edited = await getOrCreatePendingChatSend(first, {
			chatId: "chat-1",
			participantUserId: "agent-1",
			sourceContent: "hello again",
			prepareContent,
			createId: () => "message-2",
		});
		const otherChat = await getOrCreatePendingChatSend(edited, {
			chatId: "chat-2",
			participantUserId: "agent-1",
			sourceContent: "hello again",
			prepareContent,
			createId: () => "message-3",
		});

		expect(edited.clientMessageId).toBe("message-2");
		expect(otherChat.clientMessageId).toBe("message-3");
	});

	test("keeps guarded retry intents isolated by managed sender", async () => {
		const pending = new Map<string, Awaited<ReturnType<typeof getOrCreatePendingChatSend>>>();
		const preparedFor: string[] = [];
		let nextId = 0;

		async function prepareFor(participantUserId: string) {
			const key = pendingChatSendKey("chat-1", participantUserId);
			const intent = await getOrCreatePendingChatSend(pending.get(key) ?? null, {
				chatId: "chat-1",
				participantUserId,
				sourceContent: "shared draft",
				prepareContent: async (content) => {
					preparedFor.push(participantUserId);
					return `guarded:${participantUserId}:${content}`;
				},
				createId: () => `message-${++nextId}`,
			});
			pending.set(key, intent);
			return intent;
		}

		const senderA = await prepareFor("agent-a");
		const senderB = await prepareFor("agent-b");
		const senderARetry = await prepareFor("agent-a");

		expect(senderARetry).toBe(senderA);
		expect(senderB).not.toBe(senderA);
		expect(senderA.clientMessageId).toBe("message-1");
		expect(senderB.clientMessageId).toBe("message-2");
		expect(senderA.content).toBe("guarded:agent-a:shared draft");
		expect(senderB.content).toBe("guarded:agent-b:shared draft");
		expect(preparedFor).toEqual(["agent-a", "agent-b"]);
	});
});
