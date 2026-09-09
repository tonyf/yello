import { expect, spyOn, test } from "bun:test";
import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { DeliveryClient, retryAfterMs } from "./client";
import {
	CONNECT_TIMEOUT_MS,
	MAX_ERROR_BODY_BYTES,
	MAX_FRAME_BYTES,
	RETRY_MAX_MS,
	STREAM_TIMEOUT_MS,
} from "./constants";
import { batch, chatId, generation, identityId, runtimeId } from "./fixtures/journal";
import {
	chunkedResponse,
	controlledStream,
	fakeFetch,
	SSE_HEADERS,
	streamResponse,
	wire,
} from "./fixtures/stream-scenarios";

const receiver = { id: "receiver", runtime_id: runtimeId, server_url: "https://example.test" };
const hello = { type: "hello", identityId, runtimeId } as const;
const initialized = { type: "initialized" } as const;
const source = { type: "source", source: { chatId, generation, position: "0" } } as const;
const request = { start: "tail", checkpoints: [] } as const;
function client(response: () => Response | Promise<Response>) {
	return new DeliveryClient(receiver, async () => "token", fakeFetch(response));
}
async function drain(value: DeliveryClient) {
	for await (const _event of value.subscribe({ ...request, checkpoints: [] })) {
		/* EOF must throw. */
	}
}

// Timer shortening keeps the production cadence intact and tests comment-only liveness independently of the operation deadline.
async function fastTimeouts(operation: () => Promise<void>) {
	const original = globalThis.setTimeout;
	const originalNow = performance.now.bind(performance);
	const start = originalNow();
	performance.now = () => start + (originalNow() - start) * 100;
	globalThis.setTimeout = new Proxy(original, {
		apply(target, thisArg, args) {
			const [handler, delay, ...rest] = args;
			return Reflect.apply(target, thisArg, [handler, typeof delay === "number" ? delay / 100 : delay, ...rest]);
		},
	});
	try {
		await operation();
	} finally {
		globalThis.setTimeout = original;
		performance.now = originalNow;
	}
}

test("new source after initialized is accepted and EOF is a retryable disconnect", async () => {
	const events: DeliveryStreamEvent[] = [
		hello,
		initialized,
		source,
		{ type: "batch", batch: batch() },
		{ type: "heartbeat" },
	];
	const stream = client(() => streamResponse(events)).subscribe({ ...request, checkpoints: [] });
	for (const event of events) expect((await stream.next()).value).toEqual(event);
	await expect(stream.next()).rejects.toMatchObject({ code: "delivery_disconnected", disposition: "retry" });
});

test("an identical repeated source is accepted", async () => {
	const events: DeliveryStreamEvent[] = [hello, source, initialized, source, { type: "batch", batch: batch() }];
	const stream = client(() => streamResponse(events)).subscribe({ ...request, checkpoints: [] });
	for (const event of events) expect((await stream.next()).value).toEqual(event);
});

test.each([
	["missing hello", [initialized]],
	["duplicate hello", [hello, hello]],
	["heartbeat before initialized", [hello, { type: "heartbeat" }]],
	["batch before initialized", [hello, source, { type: "batch", batch: batch() }]],
	["duplicate initialized", [hello, initialized, initialized]],
	["batch without source", [hello, initialized, { type: "batch", batch: batch() }]],
	[
		"conflicting duplicate source",
		[
			hello,
			source,
			{ type: "source", source: { ...source.source, position: `${source.source.position}9` } },
			initialized,
		],
	],
	[
		"end differs from start plus one",
		[hello, source, initialized, { type: "batch", batch: { ...batch(), end: "2" } }],
	],
] satisfies Array<[string, DeliveryStreamEvent[]]>)("stream rejects %s", async (_name, events) => {
	await expect(drain(client(() => streamResponse(events)))).rejects.toMatchObject({
		code: "stream_contract_violation",
		disposition: "stop",
	});
});

test("handshake consumes initialized, closes an open stream, and returns every source", async () => {
	const open = controlledStream(wire([hello, source, initialized]));
	const value = client(() => open.response);
	expect(await value.handshake({ start: "tail", checkpoints: [] })).toEqual({ hello, sources: [source.source] });
});

test.each([
	{ prefix: [] },
	{ prefix: [hello] },
	{ prefix: [hello, source] },
])("error during handshake is terminal at every stage: %j", async ({ prefix }) => {
	const value = client(() =>
		streamResponse([...prefix, { type: "error", code: "source_gap", message: "trimmed", retryable: true, chatId }]),
	);
	await expect(value.handshake({ start: "tail", checkpoints: [] })).rejects.toMatchObject({
		code: "source_gap",
		chatId,
		disposition: "stop",
		message: expect.stringContaining(`--chat ${chatId} --reset-to-tail`),
	});
});

test("one outstanding next and close settles the pending read", async () => {
	const value = client(() => controlledStream().response);
	const stream = value.subscribe({ start: "tail", checkpoints: [] });
	const pending = stream.next();
	await expect(stream.next()).rejects.toMatchObject({ code: "stream_contract_violation" });
	stream.close();
	await expect(pending).rejects.toMatchObject({ code: "delivery_disconnected" });
});

test.each(["headers", "hello", "data"] as const)("CONNECT/STREAM timeout bounds %s", async (stage) => {
	expect(CONNECT_TIMEOUT_MS).toBe(10000);
	expect(STREAM_TIMEOUT_MS).toBe(20000);
	await fastTimeouts(async () => {
		const value = client(() =>
			stage === "headers"
				? new Promise<Response>(() => {})
				: controlledStream(stage === "data" ? wire([hello, initialized]) : "").response,
		);
		await expect(drain(value)).rejects.toMatchObject({ code: "request_timeout", disposition: "retry" });
	});
});

test.each(["hello", "data"] as const)("comment-only frames do not reset %s liveness", async (stage) => {
	await fastTimeouts(async () => {
		const open = controlledStream(stage === "data" ? wire([hello, initialized]) : "");
		const interval = setInterval(() => open.send(": keepalive\n\n"), 5);
		try {
			await expect(drain(client(() => open.response))).rejects.toMatchObject({ code: "request_timeout" });
		} finally {
			clearInterval(interval);
		}
	});
});

test("absolute deadline and abort signal settle header reads even with an uncooperative fetch", async () => {
	const value = client(() => new Promise<Response>(() => {}));
	await expect(
		value.handshake({ start: "tail", checkpoints: [] }, { deadline: performance.now() + 15 }),
	).rejects.toMatchObject({ code: "request_timeout" });
	const abort = new AbortController();
	const stream = value.subscribe({ start: "tail", checkpoints: [] }, { signal: abort.signal });
	const pending = stream.next();
	abort.abort();
	await expect(pending).rejects.toMatchObject({ code: "delivery_disconnected" });
});

test.each(["complete", "partial"] as const)("oversized %s frame preserves earlier events", async (kind) => {
	const value = client(
		() =>
			new Response(`${wire([hello])}:${"x".repeat(MAX_FRAME_BYTES)}${kind === "complete" ? "\n\n" : ""}`, {
				headers: SSE_HEADERS,
			}),
	);
	const stream = value.subscribe({ start: "tail", checkpoints: [] });
	expect((await stream.next()).value).toEqual(hello);
	await expect(stream.next()).rejects.toMatchObject({ code: "stream_frame_too_large" });
});

test("maximum byte frame with split CRLF delimiter and byte-split Unicode decode", async () => {
	const data = `\nevent: hello\ndata: ${JSON.stringify(hello)}`;
	const frame = `:${" ".repeat(MAX_FRAME_BYTES - Buffer.byteLength(data) - 1)}${data}`;
	const chunks = [new TextEncoder().encode(`${frame}\r\n\r`), new TextEncoder().encode(`\n${wire([initialized])}`)];
	expect(await client(() => chunkedResponse(chunks)).handshake({ start: "tail", checkpoints: [] })).toEqual({
		hello,
		sources: [],
	});
	const bytes = new TextEncoder().encode(wire([{ type: "error", code: "future", message: "☀🦊", retryable: true }]));
	await expect(
		drain(client(() => chunkedResponse(Array.from(bytes, (byte) => new Uint8Array([byte]))))),
	).rejects.toMatchObject({ code: "future", message: "☀🦊", disposition: "retry" });
});

test("multi-line data joins with newline and ignores id, retry, unknown fields, comments and empty frames", async () => {
	const text = `: comment\n\nid: 1\nretry: 999\nextra: value\nevent: hello\ndata: {"type":"hello",\ndata: "identityId":"${identityId}",\ndata: "runtimeId":"${runtimeId}"}\n\n${wire([initialized])}`;
	expect(
		(await client(() => new Response(text, { headers: SSE_HEADERS })).handshake({ start: "tail", checkpoints: [] }))
			.hello,
	).toEqual(hello);
});

test.each([
	["invalid JSON", new TextEncoder().encode("event: hello\ndata: nope\n\n")],
	["invalid UTF-8", new Uint8Array([255, 10, 10])],
	["mismatched event", new TextEncoder().encode(`event: heartbeat\ndata: ${JSON.stringify(hello)}\n\n`)],
])("%s is a contract violation", async (_name, bytes) => {
	await expect(drain(client(() => chunkedResponse([bytes])))).rejects.toMatchObject({
		code: "stream_contract_violation",
	});
});

test("partial EOF frame is discarded", async () => {
	const value = client(
		() => new Response(`${wire([hello, initialized])}event: heartbeat\ndata: {broken`, { headers: SSE_HEADERS }),
	);
	await expect(drain(value)).rejects.toMatchObject({ code: "delivery_disconnected" });
});

test.each(["application/json", "text/event-streaming"])("content type %s is refused", async (type) => {
	await expect(
		drain(client(() => new Response(wire([hello]), { headers: { "content-type": type } }))),
	).rejects.toMatchObject({ code: "stream_contract_violation" });
});

test.each([
	[401, "delivery_unauthorized", "stop"],
	[403, "delivery_forbidden", "stop"],
	[409, "delivery_forbidden", "stop"],
	[410, "delivery_forbidden", "stop"],
	[422, "delivery_capacity_exceeded", "stop"],
	[408, "delivery_unavailable", "retry"],
	[425, "delivery_unavailable", "retry"],
	[429, "delivery_unavailable", "retry"],
	[503, "delivery_unavailable", "retry"],
	[302, "delivery_forbidden", "stop"],
])("HTTP %d fallback is %s", async (status, code, disposition) => {
	await expect(drain(client(() => new Response("not json", { status })))).rejects.toMatchObject({ code, disposition });
});

test.each([
	[403, "source_unauthorized"],
	[409, "source_changed"],
	[410, "source_missing"],
])("structured HTTP %d preserves %s and chatId", async (status, code) => {
	await expect(
		drain(client(() => Response.json({ error: code, message: "gone", chatId }, { status }))),
	).rejects.toMatchObject({ code, chatId, disposition: "stop", message: expect.stringContaining(`--chat ${chatId}`) });
});

test("unknown HTTP codes use status while known SSE codes override retryable", async () => {
	await expect(
		drain(client(() => Response.json({ error: "future", message: "retry", chatId }, { status: 503 }))),
	).rejects.toMatchObject({ code: "future", chatId, disposition: "retry" });
	await expect(
		drain(
			client(() =>
				streamResponse([{ type: "error", code: "delivery_reconnect", message: "rotate", retryable: false }]),
			),
		),
	).rejects.toMatchObject({ code: "delivery_reconnect", disposition: "retry", retryAfterMs: 0 });
});

test("Retry-After supports seconds and HTTP-date, clamps past values, caps both forms", () => {
	const now = Date.parse("2026-09-08T00:00:00Z");
	expect(retryAfterMs("12", now)).toBe(12000);
	expect(retryAfterMs(new Date(now + 12000).toUTCString(), now)).toBe(12000);
	expect(retryAfterMs("900", now)).toBe(RETRY_MAX_MS);
	expect(retryAfterMs(new Date(now + 90000).toUTCString(), now)).toBe(RETRY_MAX_MS);
	expect(retryAfterMs("-1", now)).toBe(0);
	expect(retryAfterMs(new Date(now - 1000).toUTCString(), now)).toBe(0);
	expect(retryAfterMs("soon", now)).toBeUndefined();
	expect(retryAfterMs(null, now)).toBeUndefined();
});

test("HTTP Retry-After is carried and error body bytes are bounded", async () => {
	await expect(
		drain(client(() => Response.json({ error: "throttled" }, { status: 429, headers: { "retry-after": "90" } }))),
	).rejects.toMatchObject({ code: "throttled", retryAfterMs: RETRY_MAX_MS });
	await expect(
		drain(client(() => new Response("x".repeat(MAX_ERROR_BODY_BYTES + 1), { status: 503 }))),
	).rejects.toMatchObject({ code: "stream_frame_too_large" });
});

test("credentials load on each attempt and handshake, redirects are manual", async () => {
	let count = 0;
	const tokens: string[] = [];
	const value = new DeliveryClient(
		receiver,
		async () => `token-${++count}`,
		fakeFetch((_input, init) => {
			expect(init?.redirect).toBe("manual");
			tokens.push(new Headers(init?.headers).get("authorization") ?? "");
			return streamResponse([hello, initialized]);
		}),
	);
	await value.handshake({ start: "tail", checkpoints: [] });
	await value.handshake({ start: "tail", checkpoints: [] });
	await expect(drain(value)).rejects.toMatchObject({ code: "delivery_disconnected" });
	expect(tokens).toEqual(["Bearer token-1", "Bearer token-2", "Bearer token-3"]);
});

test("partial UTF-8 bytes count toward the unfinished frame limit", async () => {
	const bytes = Buffer.concat([Buffer.from(`:${" ".repeat(MAX_FRAME_BYTES - 1)}`), Buffer.from([0xf0])]);
	await expect(drain(client(() => chunkedResponse([bytes])))).rejects.toMatchObject({
		code: "stream_frame_too_large",
	});
});

test("expired handshake does not load credentials or fetch", async () => {
	let credentials = 0;
	let fetches = 0;
	const value = new DeliveryClient(
		receiver,
		async () => {
			credentials++;
			return "token";
		},
		fakeFetch(() => {
			fetches++;
			return streamResponse([hello, initialized]);
		}),
	);
	await expect(
		value.handshake({ start: "tail", checkpoints: [] }, { deadline: performance.now() - 1 }),
	).rejects.toMatchObject({ code: "request_timeout", disposition: "retry" });
	expect(credentials).toBe(0);
	expect(fetches).toBe(0);
});

test("buffered events cannot yield after the absolute deadline", async () => {
	const stream = client(() => streamResponse([hello, initialized])).subscribe(
		{ start: "tail", checkpoints: [] },
		{ deadline: performance.now() + 30 },
	);
	expect((await stream.next()).value).toEqual(hello);
	await Bun.sleep(40);
	await expect(stream.next()).rejects.toMatchObject({ code: "request_timeout" });
});

test("an immediately resolved fetch cannot complete after its operation deadline", async () => {
	const original = performance.now.bind(performance);
	let now = original();
	const expires = now + 10;
	performance.now = () => now;
	try {
		const value = client(() => {
			now = expires;
			return streamResponse([hello, initialized]);
		});
		await expect(value.handshake({ start: "tail", checkpoints: [] }, { deadline: expires })).rejects.toMatchObject({
			code: "request_timeout",
		});
	} finally {
		performance.now = original;
	}
});

test("broken HTTP 503 body retains the retryable status fallback", async () => {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.error(new Error("socket reset"));
		},
	});
	await expect(drain(client(() => new Response(body, { status: 503 })))).rejects.toMatchObject({
		code: "delivery_unavailable",
		disposition: "retry",
	});
});

test.each(["constructor", "toString", "__proto__"])("inherited property %s is an unknown error code", async (code) => {
	for (const retryable of [true, false]) {
		await expect(
			drain(client(() => streamResponse([{ type: "error", code, message: "future", retryable }]))),
		).rejects.toMatchObject({ code, disposition: retryable ? "retry" : "stop" });
	}
	for (const status of [503, 403]) {
		await expect(drain(client(() => Response.json({ error: code }, { status })))).rejects.toMatchObject({
			code,
			disposition: status === 503 ? "retry" : "stop",
		});
	}
});

test("coalesced burst over 256 KiB is decoded lazily without losing frames", async () => {
	const events: DeliveryStreamEvent[] = [
		hello,
		initialized,
		...Array.from({ length: 10000 }, () => ({ type: "heartbeat" as const })),
	];
	const text = wire(events);
	expect(Buffer.byteLength(text)).toBeGreaterThan(256 * 1024);
	const stream = client(() => new Response(text, { headers: SSE_HEADERS })).subscribe({
		start: "tail",
		checkpoints: [],
	});
	for (const event of events) expect((await stream.next()).value).toEqual(event);
	await expect(stream.next()).rejects.toMatchObject({ code: "delivery_disconnected" });
});

test("real HTTP stream tolerates delayed consumption of coalesced data", async () => {
	const events: DeliveryStreamEvent[] = [
		hello,
		initialized,
		...Array.from({ length: 10000 }, () => ({ type: "heartbeat" as const })),
	];
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => streamResponse(events) });
	const value = new DeliveryClient({ ...receiver, server_url: server.url.origin }, async () => "token");
	const stream = value.subscribe({ start: "tail", checkpoints: [] });
	try {
		expect((await stream.next()).value).toEqual(hello);
		await Bun.sleep(30);
		for (const event of events.slice(1)) expect((await stream.next()).value).toEqual(event);
		await expect(stream.next()).rejects.toMatchObject({ code: "delivery_disconnected" });
	} finally {
		stream.close();
		server.stop(true);
	}
});

test.each([
	"failure",
	"return",
	"close",
	"client close",
] as const)("subscription %s removes the caller signal listener", async (terminal) => {
	const abort = new AbortController();
	const removed = spyOn(abort.signal, "removeEventListener");
	const value = client(() => streamResponse([hello, initialized]));
	const stream = value.subscribe({ start: "tail", checkpoints: [] }, { signal: abort.signal });
	try {
		if (terminal === "failure") {
			await stream.next();
			await stream.next();
			await expect(stream.next()).rejects.toMatchObject({ code: "delivery_disconnected" });
		} else if (terminal === "return") await stream.return?.();
		else if (terminal === "close") stream.close();
		else value.close();
		expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
	} finally {
		removed.mockRestore();
		stream.close();
	}
});
