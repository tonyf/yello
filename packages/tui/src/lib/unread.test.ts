import { describe, expect, test } from "bun:test";
import {
	computeUnread,
	hydrateReadCursorsForViewer,
	latestValidSeqNum,
	nextUnreadChatId,
	readCursorForViewer,
} from "./unread";

describe("computeUnread", () => {
	test("no known latest seq num means no unread", () => {
		expect(computeUnread(null, null)).toEqual({ hasUnread: false, unreadCount: 0 });
		expect(computeUnread(undefined, 5)).toEqual({ hasUnread: false, unreadCount: 0 });
	});

	test("missing cursor counts every message (seq nums are 0-based)", () => {
		expect(computeUnread(0, null)).toEqual({ hasUnread: true, unreadCount: 1 });
		expect(computeUnread(4, undefined)).toEqual({ hasUnread: true, unreadCount: 5 });
	});

	test("cursor behind latest yields the gap", () => {
		expect(computeUnread(10, 7)).toEqual({ hasUnread: true, unreadCount: 3 });
	});

	test("cursor at latest is read", () => {
		expect(computeUnread(10, 10)).toEqual({ hasUnread: false, unreadCount: 0 });
	});

	test("cursor ahead of latest never goes negative", () => {
		expect(computeUnread(10, 12)).toEqual({ hasUnread: false, unreadCount: 0 });
	});

	test("cursor 0 means seq num 0 was read", () => {
		expect(computeUnread(0, 0)).toEqual({ hasUnread: false, unreadCount: 0 });
		expect(computeUnread(1, 0)).toEqual({ hasUnread: true, unreadCount: 1 });
	});
});

describe("readCursorForViewer", () => {
	test("prefers the readCursors map (chat detail shape)", () => {
		expect(readCursorForViewer({ readCursors: { "user-1": 4, "user-2": 9 }, lastReadSeqNum: 2 }, "user-1")).toBe(4);
	});

	test("falls back to lastReadSeqNum (chat list shape)", () => {
		expect(readCursorForViewer({ lastReadSeqNum: 7 }, "user-1", "user-1")).toBe(7);
		expect(readCursorForViewer({ readCursors: { "user-2": 9 }, lastReadSeqNum: 7 }, "user-1", "user-1")).toBe(7);
	});

	test("does not use a list cursor belonging to a different authenticated caller", () => {
		expect(readCursorForViewer({ lastReadSeqNum: 7 }, "managed-agent", "human-owner")).toBeNull();
		expect(
			readCursorForViewer(
				{ readCursors: { "managed-agent": 4 }, lastReadSeqNum: 7 },
				"managed-agent",
				"human-owner",
			),
		).toBe(4);
	});

	test("does not reuse the authenticated human cursor for a managed viewer", () => {
		expect(readCursorForViewer({ lastReadSeqNum: 7 }, "managed-agent", "human-owner")).toBeNull();
	});

	test("returns null when the viewer has no cursor", () => {
		expect(readCursorForViewer({}, "user-1")).toBeNull();
		expect(readCursorForViewer({ readCursors: {}, lastReadSeqNum: null }, "user-1")).toBeNull();
	});

	test("a cursor of 0 is a real cursor, not missing", () => {
		expect(readCursorForViewer({ readCursors: { "user-1": 0 } }, "user-1")).toBe(0);
		expect(readCursorForViewer({ lastReadSeqNum: 0 }, "user-1")).toBe(0);
	});
});

describe("hydrateReadCursorsForViewer", () => {
	test("hydrates only chats involving the selected managed agent", async () => {
		const chats: Array<{
			id: string;
			userAId: string;
			userBId: string;
			lastReadSeqNum: number;
			readCursors?: Record<string, number>;
		}> = [
			{ id: "chat-1", userAId: "managed-agent", userBId: "peer-1", lastReadSeqNum: 2 },
			{ id: "chat-2", userAId: "other-agent", userBId: "peer-2", lastReadSeqNum: 3 },
		];
		const firstChat = chats[0];
		if (!firstChat) throw new Error("missing fixture");
		const requested: string[] = [];

		const result = await hydrateReadCursorsForViewer(chats, "managed-agent", async (chatId) => {
			requested.push(chatId);
			return { ...firstChat, readCursors: { "managed-agent": 11 } };
		});

		expect(requested).toEqual(["chat-1"]);
		expect(result[0]?.readCursors).toEqual({ "managed-agent": 11 });
		expect(result[1]).toEqual(chats[1]);
	});

	test("keeps the list row when detail hydration fails", async () => {
		const chats = [{ id: "chat-1", userAId: "managed-agent", userBId: "peer-1", lastReadSeqNum: 2 }];
		await expect(
			hydrateReadCursorsForViewer(chats, "managed-agent", async () => {
				throw new Error("offline");
			}),
		).resolves.toEqual(chats);
	});
});

describe("latestValidSeqNum", () => {
	test("returns the highest verified seq num", () => {
		expect(
			latestValidSeqNum([
				{ seqNum: 0, isValid: true },
				{ seqNum: 1, isValid: true },
				{ seqNum: 2, isValid: true },
			]),
		).toBe(2);
	});

	test("skips trailing unverified messages", () => {
		expect(
			latestValidSeqNum([
				{ seqNum: 0, isValid: true },
				{ seqNum: 1, isValid: false },
			]),
		).toBe(0);
	});

	test("returns null when nothing verifies", () => {
		expect(latestValidSeqNum([])).toBeNull();
		expect(latestValidSeqNum([{ seqNum: 0, isValid: false }])).toBeNull();
	});
});

describe("nextUnreadChatId", () => {
	const unread = { hasUnread: true, unreadCount: 2 };
	const read = { hasUnread: false, unreadCount: 0 };

	test("finds the next unread chat after the current one", () => {
		expect(nextUnreadChatId(["a", "b", "c"], { a: read, b: unread, c: unread }, "a")).toBe("b");
		expect(nextUnreadChatId(["a", "b", "c"], { a: read, b: read, c: unread }, "a")).toBe("c");
	});

	test("wraps around the list", () => {
		expect(nextUnreadChatId(["a", "b", "c"], { a: unread, b: read, c: read }, "c")).toBe("a");
	});

	test("skips the current chat even when it is unread", () => {
		expect(nextUnreadChatId(["a", "b"], { a: unread, b: read }, "a")).toBeNull();
	});

	test("works with no current selection", () => {
		expect(nextUnreadChatId(["a", "b"], { a: read, b: unread }, null)).toBe("b");
	});

	test("returns null when nothing is unread or the list is empty", () => {
		expect(nextUnreadChatId(["a", "b"], { a: read, b: read }, "a")).toBeNull();
		expect(nextUnreadChatId([], {}, null)).toBeNull();
	});

	test("treats chats missing from the map as read", () => {
		expect(nextUnreadChatId(["a", "b"], {}, "a")).toBeNull();
	});
});
