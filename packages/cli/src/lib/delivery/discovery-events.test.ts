import { expect, test } from "bun:test";
import { discoveryEvents } from "./discovery-events";

function response(chunks: string[]) {
	return new Response(
		new ReadableStream({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
				controller.close();
			},
		}),
	);
}

test("advisory SSE handles fragmented CRLF frames and excludes comments from event data", async () => {
	const id = crypto.randomUUID();

	const input = response([
		"event: ready\r",
		'\ndata: {"type":"ready"}\r\n\r\n: keepalive\n\n',
		`data: {"type":"chat_activity","chatId":"${id}"}\n\n`,
	]);

	const events = [];

	for await (const event of discoveryEvents(input, new AbortController().signal)) events.push(event);
	expect(events).toEqual([{ type: "ready" }, { type: "chat_activity", chatId: id }]);
});

test("transport chunks may contain many complete bounded events", async () => {
	const id = crypto.randomUUID();
	const frame = `data: ${JSON.stringify({ type: "chat_activity", chatId: id })}\n\n`;
	const input = response([frame.repeat(1000)]);
	let count = 0;

	for await (const event of discoveryEvents(input, new AbortController().signal)) {
		expect(event).toEqual({ type: "chat_activity", chatId: id });
		count++;
	}

	expect(count).toBe(1000);
});

test("malformed, oversized, and unknown discovery events do not become delivery input", async () => {
	for (const content of [
		'data: {"type":"message","content":"not input"}\n\n',
		"data: invalid-json\n\n",
		`data: ${"x".repeat(9000)}\n`,
		"x".repeat(65537),
	]) {
		let failed = false;

		try {
			for await (const _ of discoveryEvents(response([content]), new AbortController().signal)) {
			}
		} catch {
			failed = true;
		}

		expect(failed).toBe(true);
	}
});
