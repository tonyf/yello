import {
	decodeConversationCursor,
	encodeConversationCursor,
	newDirectionalLayout,
} from "@yellobook/server/directional-protocol";
import { beforeEach, expect, it, vi } from "vitest";
import { advanceChatLastSeen, getChatLastSeen, messageIsUnread } from "./chat-last-seen";

const chatId = crypto.randomUUID();

const layout = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID());

const cursor = (a: string, b: string) =>
	encodeConversationCursor({
		v: 2,
		chatId,
		fromAgentId: null,
		directions: layout.directions.map((d, i) => ({ ...d, position: i ? b : a, tail: "100" })),
	});

beforeEach(() => {
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
	});
});

it("merges concurrent human reading progress independently", () => {
	advanceChatLastSeen("viewer", chatId, cursor("10", "2"));
	advanceChatLastSeen("viewer", chatId, cursor("5", "8"));
	expect(decodeConversationCursor(getChatLastSeen("viewer", chatId)!).directions.map((d) => d.position)).toEqual([
		"10",
		"8",
	]);
});

it("marks a message at the next unread position as unread", () => {
	const d = layout.directions[0];
	const entry = { streamId: d.streamId, generation: d.generation, position: "5" };
	expect(messageIsUnread(entry, cursor("5", "2"))).toBe(true);
	expect(messageIsUnread(entry, cursor("6", "2"))).toBe(false);
});
