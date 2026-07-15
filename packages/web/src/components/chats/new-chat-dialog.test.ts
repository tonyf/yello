// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import type { Chat } from "@yellobook/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildAgentChatPayload,
	buildAgentChatSelection,
	findExactAgentChat,
	useDebouncedContactSearch,
} from "./new-chat-dialog";

afterEach(() => vi.useRealTimers());

function chat(id: string, userAId: string, userBId: string): Chat {
	return {
		id,
		userAId,
		userBId,
		createdAt: "2026-07-14T00:00:00.000Z",
		userAName: "Agent A",
		userAImage: null,
		userAUsername: "agent-a",
		userBName: "Agent B",
		userBImage: null,
		userBUsername: "agent-b",
	};
}

describe("agent-to-agent new chat invariants", () => {
	it("serializes only the acting agent and peer agent IDs", () => {
		const humanUserId = "human-user-id";
		const payload = buildAgentChatPayload("acting-agent-id", "peer-agent-id");

		expect(payload).toEqual({ agentUserId: "acting-agent-id", peerAgentUserId: "peer-agent-id" });
		expect(Object.values(payload)).not.toContain(humanUserId);
		expect(payload).not.toHaveProperty("userId");
	});

	it("detects an existing chat only for the exact unordered agent pair", () => {
		const chats = [
			chat("wrong-source", "different-agent", "peer-agent"),
			chat("exact", "peer-agent", "acting-agent"),
		];

		expect(findExactAgentChat(chats, "acting-agent", "peer-agent")?.id).toBe("exact");
		expect(findExactAgentChat(chats, "acting-agent", "unrelated-agent")).toBeUndefined();
	});

	it("preserves the explicitly selected acting agent when opening the chat", () => {
		expect(buildAgentChatSelection("chat-1", "agent-b")).toEqual({
			chatId: "chat-1",
			actingAgentUserId: "agent-b",
		});
	});

	it("debounces the server-backed contact search value", () => {
		vi.useFakeTimers();
		const { result, rerender } = renderHook(({ search }) => useDebouncedContactSearch(search), {
			initialProps: { search: "" },
		});

		rerender({ search: "  remote contact  " });
		expect(result.current).toBe("");
		act(() => vi.advanceTimersByTime(299));
		expect(result.current).toBe("");
		act(() => vi.advanceTimersByTime(1));
		expect(result.current).toBe("remote contact");
	});
});
