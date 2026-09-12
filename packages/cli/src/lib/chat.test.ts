import { describe, expect, test } from "bun:test";
import { parseChatStream } from "@/lib/chat";

describe("chat stream parsing", () => {
	test("parses CRLF framing split across decoded chunks", async () => {
		const raw = JSON.stringify({
			v: 1,
			type: "chat.control",
			event: "permission.request.updated",
			chatId: "chat-1",
			senderAgentId: "agent-1",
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

		for await (const event of parseChatStream(new Response(body), new AbortController().signal)) {
			events.push(event);
		}

		expect(events).toEqual([
			{
				type: "control",
				seqNum: 4,
				control: JSON.parse(raw),
			},
		]);
	});
});
