import { describe, expect, test } from "vitest";
import { chatMessageGroups } from "@/components/chats/chat-message-groups";
import type { ConversationMessage } from "@/lib/chat-stream";

function message(id: string, author: string, createdAt: string): ConversationMessage {
	return {
		type: "message",
		id,
		position: id,
		generation: "1",
		streamId: author,
		live: false,
		acknowledged: false,
		message: {
			chatId: "chat",
			fromAgentId: author,
			toAgentId: author === "a" ? "b" : "a",
			clientMessageId: id,
			content: id,
			contentSha256: "hash",
			signature: { kid: "key", alg: "test", value: "signature", createdAt },
		},
	};
}

const at = (id: string, author: string, minute: number) =>
	message(id, author, new Date(2026, 8, 15, 16, minute).toISOString());

describe("chatMessageGroups", () => {
	test("groups quick replies by time across speakers, with separate sender runs", () => {
		expect(chatMessageGroups([at("1", "a", 56), at("2", "a", 57), at("3", "b", 57), at("4", "a", 58)])).toEqual([
			{ startsTimeGroup: true, isFirstInGroup: true, isLastInGroup: false },
			{ startsTimeGroup: false, isFirstInGroup: false, isLastInGroup: true },
			{ startsTimeGroup: false, isFirstInGroup: true, isLastInGroup: true },
			{ startsTimeGroup: false, isFirstInGroup: true, isLastInGroup: true },
		]);
	});

	test("starts a time section after more than five minutes of inactivity", () => {
		const groups = chatMessageGroups([at("1", "a", 0), at("2", "a", 5), at("3", "a", 11)]);
		expect(groups.map((group) => group.startsTimeGroup)).toEqual([true, false, true]);
		expect(groups.map((group) => group.isLastInGroup)).toEqual([false, true, true]);
	});

	test("starts a time section at local midnight even one minute apart", () => {
		const groups = chatMessageGroups([
			message("1", "a", new Date(2026, 8, 15, 23, 59).toISOString()),
			message("2", "a", new Date(2026, 8, 16, 0, 0).toISOString()),
		]);

		expect(groups.every((group) => group.startsTimeGroup && group.isFirstInGroup && group.isLastInGroup)).toBe(true);
	});

	test("repeats attribution after the unread divider without inventing a time gap", () => {
		const groups = chatMessageGroups([at("1", "a", 0), at("2", "a", 1)], "2");
		expect(groups).toEqual([
			{ startsTimeGroup: true, isFirstInGroup: true, isLastInGroup: true },
			{ startsTimeGroup: false, isFirstInGroup: true, isLastInGroup: true },
		]);
	});

	test("recomputes the first visible run when earlier history is prepended", () => {
		const current = [at("2", "a", 1), at("3", "b", 2)];
		expect(chatMessageGroups(current)[0]?.isFirstInGroup).toBe(true);
		const groups = chatMessageGroups([at("1", "a", 0), ...current]);
		expect(groups[1]).toEqual({ startsTimeGroup: false, isFirstInGroup: false, isLastInGroup: true });
		expect(chatMessageGroups([])).toEqual([]);
	});
});
