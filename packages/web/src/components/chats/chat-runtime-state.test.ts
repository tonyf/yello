import { describe, expect, test } from "vitest";
import { senderScopedChatRuntimeKey } from "./chat-runtime-state";

describe("senderScopedChatRuntimeKey", () => {
	test("changes when a human switches the managed sender for the same chat", () => {
		expect(senderScopedChatRuntimeKey("chat-1", "agent-a")).not.toBe(senderScopedChatRuntimeKey("chat-1", "agent-b"));
	});

	test("keeps unselected and selected sender state in separate runtimes", () => {
		expect(senderScopedChatRuntimeKey("chat-1", null)).not.toBe(senderScopedChatRuntimeKey("chat-1", "agent-a"));
	});
});
