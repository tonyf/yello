import type { ChatControlRecordV1 } from "@yellobook/server/chat-protocol";
import { describe, expect, it } from "vitest";
import {
	chatControlInvalidationKeys,
	earlierPageRange,
	initialWindowStart,
	parseChatMessageResponse,
	reconnectDelayMs,
	shouldInvalidateChatControl,
	visibleChatTail,
} from "./chat-stream";

function control(event: ChatControlRecordV1["event"]): ChatControlRecordV1 {
	return {
		v: 1,
		type: "chat.control",
		event,
		chatId: "chat-1",
		senderAgentId: "agent-a",
		refId: "ref-1",
		createdAt: "2026-01-01T00:00:00.000Z",
	};
}

describe("chat stream response parsing", () => {
	it("parses CRLF framing split across decoded chunks", async () => {
		const raw = JSON.stringify({
			v: 1,
			type: "chat.control",
			event: "permission.request.updated",
			chatId: "chat-1",
			senderAgentId: "agent-a",
			refId: "request-1",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode("event: message\r"));
				controller.enqueue(encoder.encode(`\nid: 4\r\ndata: ${raw}\r\n\r`));
				controller.enqueue(encoder.encode("\n"));
				controller.close();
			},
		});

		const events = [];
		for await (const event of parseChatMessageResponse(new Response(body), new AbortController().signal)) {
			events.push(event);
		}

		expect(events).toEqual([{ type: "control", seqNum: 4, control: JSON.parse(raw) }]);
	});
});

describe("chat control delivery boundary", () => {
	it("invalidates during initial synchronization and live delivery, but not earlier history", () => {
		expect(shouldInvalidateChatControl("backfill")).toBe(true);
		expect(shouldInvalidateChatControl("follow")).toBe(true);
		expect(shouldInvalidateChatControl("earlier")).toBe(false);
	});
});

describe("chatControlInvalidationKeys", () => {
	it("invalidates permission requests when a request is created", () => {
		expect(chatControlInvalidationKeys(control("permission.request.created"))).toEqual([
			["chats", "permissionRequests", "chat-1"],
		]);
	});

	it("invalidates permission requests when a request is updated", () => {
		expect(chatControlInvalidationKeys(control("permission.request.updated"))).toEqual([
			["chats", "permissionRequests", "chat-1"],
		]);
	});

	it("invalidates permission requests and grants when a request is decided", () => {
		expect(chatControlInvalidationKeys(control("permission.request.decided"))).toEqual([
			["chats", "permissionRequests", "chat-1"],
			["chats", "grants", "chat-1"],
		]);
	});

	it("invalidates grants when a grant is revoked", () => {
		expect(chatControlInvalidationKeys(control("permission.grant.revoked"))).toEqual([["chats", "grants", "chat-1"]]);
	});

	it("invalidates the sender-scoped policy when the policy changes", () => {
		expect(chatControlInvalidationKeys(control("policy.updated"))).toEqual([
			["chats", "policy", "chat-1", "agent-a"],
		]);
	});
});

describe("reconnectDelayMs", () => {
	it("doubles from one second and caps at thirty seconds", () => {
		expect(reconnectDelayMs(1)).toBe(1000);
		expect(reconnectDelayMs(2)).toBe(2000);
		expect(reconnectDelayMs(3)).toBe(4000);
		expect(reconnectDelayMs(5)).toBe(16_000);
		expect(reconnectDelayMs(6)).toBe(30_000);
		expect(reconnectDelayMs(50)).toBe(30_000);
	});

	it("treats a non-positive failure count as the first failure", () => {
		expect(reconnectDelayMs(0)).toBe(1000);
	});
});

describe("initialWindowStart", () => {
	it("anchors the window one window-length behind the probed tail", () => {
		expect(initialWindowStart(1000)).toBe(800);
		expect(initialWindowStart(201)).toBe(1);
	});

	it("clamps to the stream start for short and empty streams", () => {
		expect(initialWindowStart(0)).toBe(0);
		expect(initialWindowStart(150)).toBe(0);
		expect(initialWindowStart(200)).toBe(0);
	});
});

describe("earlierPageRange", () => {
	it("requests one full page ending exactly at the loaded window", () => {
		expect(earlierPageRange(450)).toEqual({ startIdx: 250, limit: 200 });
		expect(earlierPageRange(201)).toEqual({ startIdx: 1, limit: 200 });
	});

	it("clamps the final page to the stream start", () => {
		expect(earlierPageRange(200)).toEqual({ startIdx: 0, limit: 200 });
		expect(earlierPageRange(150)).toEqual({ startIdx: 0, limit: 150 });
		expect(earlierPageRange(1)).toEqual({ startIdx: 0, limit: 1 });
	});

	it("never overlaps the loaded window and always makes progress", () => {
		for (const earliest of [1, 199, 200, 201, 500, 12_345]) {
			const { startIdx, limit } = earlierPageRange(earliest);
			expect(startIdx + limit).toBe(earliest);
			expect(startIdx).toBeGreaterThanOrEqual(0);
			expect(limit).toBeGreaterThan(0);
			expect(limit).toBeLessThanOrEqual(200);
		}
	});
});

it("keeps maintenance positions out of unread state while retaining old-server compatibility", () => {
	expect(visibleChatTail({ tail: { seqNum: 8 }, latestVisibleSeqNum: 3 })).toBe(3);
	expect(visibleChatTail({ tail: { seqNum: 8 }, latestVisibleSeqNum: null })).toBeNull();
	expect(visibleChatTail({ tail: { seqNum: 8 } })).toBe(7);
});
