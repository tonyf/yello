import { describe, expect, test } from "bun:test";
import { parseEventPage, parseEventStream } from "./events";

const source = {
	kind: "chat" as const,
	id: "30000000-0000-4000-8000-000000000001",
	generation: "40000000-0000-4000-8000-000000000001",
};
const page = {
	version: 2 as const,
	source,
	fromSeqNum: "0",
	nextSeqNum: "9007199254740993",
	events: [],
	hasMore: false,
};
const frame = (value: typeof page) =>
	`id: ${value.nextSeqNum}\nevent: yello.events\ndata: ${JSON.stringify(value)}\n\n`;

test("drains coalesced complete frames before limiting the incomplete buffer", async () => {
	const frames = Array.from({ length: 1500 }, (_, i) =>
		frame({ ...page, fromSeqNum: String(i), nextSeqNum: String(i + 1) }),
	);
	expect(frames.join("").length).toBeGreaterThan(256 * 1024);
	let count = 0;
	for await (const _value of parseEventStream(new Response(frames.join("")), new AbortController().signal)) count++;
	expect(count).toBe(1500);
	await expect(
		parseEventStream(new Response(`${"x".repeat(256 * 1024 + 1)}\n\n`), new AbortController().signal).next(),
	).rejects.toMatchObject({ code: "invalid_event_stream" });
});

test("rejects forward jumps, replays, and source changes between valid pages", async () => {
	for (const second of [
		{ ...page, fromSeqNum: "9007199254740994" },
		{ ...page, fromSeqNum: "0" },
		{ ...page, fromSeqNum: page.nextSeqNum, source: { ...source, generation: crypto.randomUUID() } },
	]) {
		const stream = parseEventStream(
			new Response(frame(page) + frame({ ...second, nextSeqNum: "9007199254740995" })),
			new AbortController().signal,
		);
		expect((await stream.next()).value).toEqual(page);
		await expect(stream.next()).rejects.toMatchObject({ code: "invalid_event_stream" });
	}
});

test("validates the first page against the requested source and checkpoint", async () => {
	for (const expected of [
		{ source, nextSeqNum: "1" },
		{ source: { ...source, generation: crypto.randomUUID() }, nextSeqNum: "0" },
	]) {
		await expect(
			parseEventStream(new Response(frame(page)), new AbortController().signal, expected).next(),
		).rejects.toMatchObject({ code: "invalid_event_stream" });
	}
});
describe("Yello v2 event parsing", () => {
	test("preserves exact sequence strings across split SSE frames", async () => {
		const frame = `: keepalive\r\n\r\nid: ${page.nextSeqNum}\r\nevent: yello.events\r\ndata: ${JSON.stringify(page)}\r\n\r\n`;
		const chunks = [frame.slice(0, 13), frame.slice(13, 60), frame.slice(60)];
		const response = new Response(
			new ReadableStream({
				pull(c) {
					const next = chunks.shift();
					if (next) c.enqueue(new TextEncoder().encode(next));
					else c.close();
				},
			}),
		);
		const pages = [];
		for await (const value of parseEventStream(response, new AbortController().signal)) pages.push(value);
		expect(pages).toEqual([page]);
	});
	test("rejects legacy numeric cursors and mismatched frame checkpoints", async () => {
		expect(() => parseEventPage({ events: [], nextCursor: 3, hasMore: false })).toThrow();
		expect(() => parseEventPage({ ...page, nextSeqNum: 9007199254740992 })).toThrow();
		await expect(
			parseEventStream(
				new Response(`id: 3\nevent: yello.events\ndata: ${JSON.stringify(page)}\n\n`),
				new AbortController().signal,
			).next(),
		).rejects.toMatchObject({ code: "invalid_event_stream" });
	});
	test("rejects events outside their source or checkpoint interval", () => {
		const event = {
			eventId: "one",
			kind: "chat.message",
			seqNum: "1",
			chatId: source.id,
			messageSeqNum: "1",
			createdAt: new Date().toISOString(),
		};
		expect(parseEventPage({ ...page, events: [event] }).events).toHaveLength(1);
		expect(() => parseEventPage({ ...page, events: [{ ...event, chatId: source.generation }] })).toThrow();
		expect(() => parseEventPage({ ...page, fromSeqNum: "2", events: [event] })).toThrow();
	});
	test("rejects oversized frames", async () => {
		await expect(
			parseEventStream(new Response("x".repeat(256 * 1024 + 1)), new AbortController().signal).next(),
		).rejects.toMatchObject({ code: "invalid_event_stream" });
	});
});

test.each([
	false,
	true,
])("surfaces terminal stream errors without advancing any checkpoint (retryable %s)", async (retryable) => {
	const error = {
		version: 2,
		error: { code: retryable ? "stream_unavailable" : "cursor_expired", message: "History unavailable", retryable },
	};
	await expect(
		parseEventStream(
			new Response(`event: yello.error\ndata: ${JSON.stringify(error)}\n\n`),
			new AbortController().signal,
		).next(),
	).rejects.toMatchObject({ code: error.error.code, status: retryable ? 503 : 409 });
});

test("rejects unsupported swarm delivery pages", () => {
	expect(() =>
		parseEventPage({
			version: 2,
			source: {
				kind: "swarm",
				id: "10000000-0000-4000-8000-000000000001",
				generation: "20000000-0000-4000-8000-000000000001",
			},
			fromSeqNum: "0",
			nextSeqNum: "0",
			hasMore: false,
			events: [],
		}),
	).toThrow();
});
