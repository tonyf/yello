import { describe, expect, test } from "vitest";
import { buildChatRouteSearch, parseChatRouteSearch } from "./chat-route-state";

describe("chat route state", () => {
	test("preserves a valid acting sender across a parsed reload or direct URL", () => {
		expect(parseChatRouteSearch({ chat: "chat-1", sender: "agent-2" })).toEqual({
			chat: "chat-1",
			sender: "agent-2",
		});
	});

	test("keeps an ambiguous deep link sender-free", () => {
		expect(parseChatRouteSearch({ chat: "chat-1" })).toEqual({ chat: "chat-1", sender: undefined });
	});

	test("never retains a sender without a selected chat", () => {
		expect(parseChatRouteSearch({ sender: "agent-2" })).toEqual({});
		expect(buildChatRouteSearch(null, "agent-2")).toEqual({});
	});

	test("builds persisted new-chat selection state", () => {
		expect(buildChatRouteSearch("chat-1", "agent-2")).toEqual({ chat: "chat-1", sender: "agent-2" });
	});
});
