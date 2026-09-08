import { describe, expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { HttpDeliveryClient, sourceRecovery } from "./client";
import { MAX_ERROR_BODY_BYTES, MAX_FRAME_BYTES, STREAM_TIMEOUT_MS } from "./constants";

const receiver = {
	id: "00000000-0000-4000-8000-000000000001",
	runtimeId: "00000000-0000-4000-8000-000000000002",
	identityId: "00000000-0000-4000-8000-000000000003",
	serverUrl: "https://example.test",
};
const hello = { type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId };
const generation = "2026-09-07T00:00:00.000Z";
const sseHeaders = { headers: { "content-type": "text/event-stream" } };
const encode = (text: string) => new TextEncoder().encode(text);
const wire = (events: unknown[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

type Respond = (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>;
function client(respond: Respond) {
	const scopes: unknown[] = [];
	const requests: RequestInit[] = [];
	const auth: Pick<AgentAuthClient, "signJwt"> = {
		signJwt: async (scope: unknown) => {
			scopes.push(scope);
			return { token: "test-credential", expiresAt: Date.now() + 60000, expires_in: 60 };
		},
	};
	const fetcher = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			if (init) requests.push(init);
			return respond(input, init);
		},
		{ preconnect: () => {} },
	) as typeof fetch;
	return { value: new HttpDeliveryClient(receiver, auth, fetcher), scopes, requests };
}
function sse(events: unknown[]) {
	return new Response(wire(events), sseHeaders);
}
/** A stream that stays open after its prefix and, like a real fetch body, errors when the request is aborted. */
function open(prefix: string, signal?: AbortSignal | null) {
	return new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				if (prefix) controller.enqueue(encode(prefix));
				signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
			},
		}),
		sseHeaders,
	);
}
function chunked(chunks: Uint8Array[]) {
	const pending = [...chunks];
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				const chunk = pending.shift();
				if (chunk === undefined) controller.close();
				else controller.enqueue(chunk);
			},
		}),
		sseHeaders,
	);
}
/** Runs `operation` with the stream deadline shortened so timeout classification is testable in milliseconds. */
async function withShortDeadline<T>(operation: () => Promise<T>) {
	const real = globalThis.setTimeout;
	globalThis.setTimeout = new Proxy(real, {
		apply(target, thisArg, args) {
			const [handler, delay, ...rest] = args;
			return Reflect.apply(target, thisArg, [handler, delay === STREAM_TIMEOUT_MS ? 20 : delay, ...rest]);
		},
	});
	try {
		return await operation();
	} finally {
		globalThis.setTimeout = real;
	}
}
/** Consume a subscription past the handshake until it fails, returning the failure. */
async function drain(client: HttpDeliveryClient) {
	try {
		for await (const _ of client.subscribe({ start: "resume", checkpoints: [] }));
	} catch (error) {
		return error as { code: string; message: string; disposition: string };
	}
	throw new Error("subscription ended without failing");
}
async function collect(client: HttpDeliveryClient, events: unknown[], count: number) {
	const stream = client.subscribe({ start: "resume", checkpoints: [] });
	const observed: unknown[] = [];
	try {
		for (let index = 0; index < count; index++) observed.push((await stream.next()).value);
		return { observed, next: () => stream.next() };
	} finally {
		if (observed.length === events.length) await stream.return(undefined);
	}
}

describe("handshake", () => {
	test("pins runtime credentials, requests both capabilities, and refuses redirects", async () => {
		const f = client((input, init) => {
			expect(String(input)).toBe("https://example.test/api/delivery/stream");
			expect(init?.method).toBe("POST");
			expect(init?.redirect).toBe("manual");
			expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-credential");
			expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
			expect(JSON.parse(String(init?.body))).toEqual({ start: "resume", checkpoints: [] });
			return sse([hello]);
		});
		await f.value.check();
		expect(f.scopes).toEqual([{ agentId: receiver.runtimeId, capabilities: ["chats:list", "chats:read"] }]);
		const redirected = client(
			() => new Response(null, { status: 302, headers: { location: "https://different.test" } }),
		);
		await expect(redirected.value.check()).rejects.toMatchObject({
			disposition: "stop",
			code: "delivery_http_error",
		});
	});
	test("check returns after the handshake without draining an open stream", async () => {
		const f = client((_, init) => open(wire([hello]), init?.signal));
		await f.value.check();
	});
	test.each([
		["runtime", { ...hello, runtimeId: "00000000-0000-4000-8000-0000000000aa" }],
		["identity", { ...hello, identityId: "00000000-0000-4000-8000-0000000000bb" }],
	])("rejects a changed %s instead of silently adopting it", async (_, changed) => {
		const f = client(() => sse([changed]));
		await expect(f.value.check()).rejects.toMatchObject({ code: "receiver_identity_changed", disposition: "stop" });
	});
	test.each([
		["a stream that omits its handshake", [{ type: "initialized" }]],
		["a repeated handshake", [hello, hello]],
		["an unknown event", [hello, { type: "surprise" }]],
		["an event with extra keys", [hello, { type: "heartbeat", extra: 1 }]],
	])("rejects %s as a protocol failure", async (_, events) => {
		const f = client(() => sse(events));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
		try {
			await expect(
				(async () => {
					for await (const _ of stream);
				})(),
			).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
		} finally {
			await stream.return(undefined);
		}
	});
	test.each([
		["invalid JSON", "data: {nope\n\n"],
		["a non-stream content type", undefined],
	])("rejects %s", async (_, body) => {
		const f = client(() => (body === undefined ? Response.json({ ok: true }) : new Response(body, sseHeaders)));
		await expect(f.value.check()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
	});
	test("a rejected fetch is a retryable disconnect", async () => {
		const f = client(() => {
			throw new TypeError("connection refused");
		});
		await expect(f.value.check()).rejects.toMatchObject({
			code: "delivery_disconnected",
			disposition: "retry",
			message: "Delivery connection failed: connection refused",
		});
	});
});

describe("source and batch contract", () => {
	const chatId = "00000000-0000-4000-8000-00000000c0de";
	const source = { chatId, generation };
	const batch = (start: number, end: number, tail = end) => ({
		type: "batch",
		batch: { source, start: String(start), end: String(end), tail: String(tail), messages: [] },
	});
	test("rejects initialization that omits a saved source", async () => {
		const f = client(() => sse([hello, { type: "initialized" }]));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [{ ...source, position: "0" }] });
		await stream.next();
		await expect(stream.next()).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
	test("never advances a requested checkpoint from the server's adjusted source", async () => {
		const cursor = { ...source, position: "5" };
		const f = client(() => sse([hello, { type: "source", source: { ...cursor, position: "10" } }]));
		const events = f.value.subscribe({ start: "resume", checkpoints: [cursor] });
		await events.next();
		await expect(events.next()).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
	test("accepts a saved source at its checkpoint and batches that continue it", async () => {
		const cursor = { ...source, position: "5" };
		const events = [
			hello,
			{ type: "source", source: cursor },
			{ type: "initialized" },
			{ type: "heartbeat" },
			batch(5, 7, 9),
			batch(7, 9),
		];
		const f = client(() => sse(events));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [cursor] });
		const observed: unknown[] = [];
		for (let index = 0; index < events.length; index++) observed.push((await stream.next()).value);
		expect(observed).toEqual(events);
		// The server closing the stream is a retryable disconnect, never a clean end.
		await expect(stream.next()).rejects.toMatchObject({ code: "delivery_disconnected", disposition: "retry" });
	});
	test.each([
		["a repeated source", [{ type: "source", source: { ...source, position: "0" } }]],
		["a batch before initialization", [batch(0, 1)]],
		[
			"a batch for an unknown chat",
			[
				{ type: "initialized" },
				{
					...batch(0, 1),
					batch: { ...batch(0, 1).batch, source: { ...source, chatId: "00000000-0000-4000-8000-00000000beef" } },
				},
			],
		],
		["a batch that skips ahead", [{ type: "initialized" }, batch(1, 2)]],
		[
			"a batch from another generation",
			[
				{ type: "initialized" },
				{
					...batch(0, 1),
					batch: { ...batch(0, 1).batch, source: { ...source, generation: "2026-09-08T00:00:00.000Z" } },
				},
			],
		],
		["an empty scanned range", [{ type: "initialized" }, batch(0, 0)]],
		["a tail before the scanned end", [{ type: "initialized" }, batch(0, 2, 1)]],
		["a batch that does not continue the previous batch", [{ type: "initialized" }, batch(0, 2), batch(1, 3)]],
		["a repeated initialization", [{ type: "initialized" }, { type: "initialized" }]],
	])("rejects %s", async (_, events) => {
		const prefix = [hello, { type: "source", source: { ...source, position: "0" } }];
		const f = client(() => sse([...prefix, ...events]));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
		try {
			for (const expected of [...prefix, ...events.slice(0, -1)])
				expect((await stream.next()).value).toEqual(expected);
			await expect(stream.next()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
		} finally {
			await stream.return(undefined);
		}
	});
	test("rejects a request with duplicate checkpoints before connecting", async () => {
		const f = client(() => sse([hello]));
		const cursor = { ...source, position: "0" };
		const stream = f.value.subscribe({ start: "resume", checkpoints: [cursor, cursor] });
		await expect(stream.next()).rejects.toBeInstanceOf(Error);
		expect(f.requests).toHaveLength(0);
	});
});

describe("frames", () => {
	function burst() {
		const source = { chatId: "00000000-0000-4000-8000-0000000b0057", generation };
		return [
			hello,
			{ type: "source", source: { ...source, position: "0" } },
			{ type: "initialized" },
			...Array.from({ length: 2000 }, (_, index) => ({
				type: "batch",
				batch: { source, start: String(index), end: String(index + 1), tail: "2000", messages: [] },
			})),
		];
	}
	test("accepts a coalesced chunk larger than 256 KiB without losing event order", async () => {
		const expected = burst();
		const text = wire(expected);
		expect(Buffer.byteLength(text)).toBeGreaterThan(256 * 1024);
		const f = client(() => chunked([encode(text)]));
		const { observed } = await collect(f.value, expected, expected.length);
		expect(observed).toEqual(expected);
	});
	test("delayed consumption of a real HTTP burst preserves every batch", async () => {
		const expected = burst();
		const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => sse(expected) });
		const value = new HttpDeliveryClient(
			{ ...receiver, serverUrl: server.url.origin },
			{
				signJwt: async () => ({ token: "fixture", expiresAt: Date.now() + 60000, expires_in: 60 }),
			},
		);
		const stream = value.subscribe({ start: "resume", checkpoints: [] });
		try {
			const observed = [(await stream.next()).value];
			await Bun.sleep(300); // Let HTTP buffer and coalesce while the receiver handles its pending receipt.
			for (let index = 1; index < expected.length; index++) observed.push((await stream.next()).value);
			expect(observed).toEqual(expected);
		} finally {
			value.close();
			await stream.return(undefined);
			server.stop(true);
		}
	});
	test.each([
		"complete",
		"unfinished",
	])("rejects an oversized %s frame only after yielding earlier valid events", async (kind) => {
		const prefix = encode(wire([hello]));
		const invalid = encode(`data: ${"x".repeat(MAX_FRAME_BYTES - 5)}${kind === "complete" ? "\n\n" : ""}`);
		const bytes = new Uint8Array(prefix.length + invalid.length);
		bytes.set(prefix);
		bytes.set(invalid, prefix.length);
		const f = client(() => chunked([bytes]));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
		try {
			expect((await stream.next()).value).toEqual(hello);
			await expect(stream.next()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
		} finally {
			await stream.return(undefined);
		}
	});
	test("accepts a maximum-size frame whose CRLF delimiter spans chunks", async () => {
		const data = `\ndata: ${JSON.stringify(hello)}`;
		const frame = `:${" ".repeat(MAX_FRAME_BYTES - Buffer.byteLength(data) - 1)}${data}`;
		expect(Buffer.byteLength(frame)).toBe(MAX_FRAME_BYTES);
		const f = client(() => chunked([encode(`${frame}\r\n\r`), encode("\n")]));
		await f.value.check();
	});
	test("decodes byte-split UTF-8 and CRLF frames, ignoring comments and blank frames", async () => {
		const error = { type: "error", code: "test", message: "Paused ☀", retryable: true };
		const bytes = encode(
			`: keepalive\r\n\r\n\r\n\r\ndata: ${JSON.stringify(hello)}\r\n\r\nevent: error\r\ndata: ${JSON.stringify(error)}\r\n\r\n`,
		);
		const f = client(() => chunked(Array.from(bytes, (byte) => new Uint8Array([byte]))));
		const events = f.value.subscribe({ start: "resume", checkpoints: [] });
		expect((await events.next()).value).toEqual(hello);
		await expect(events.next()).rejects.toMatchObject({ code: "test", message: "Paused ☀", disposition: "retry" });
	});
	test("joins multi-line data fields with newlines", async () => {
		const text = `data: {"type":"hello",\ndata: "identityId":"${receiver.identityId}",\ndata: "runtimeId":"${receiver.runtimeId}"}\n\n`;
		const f = client(() => new Response(text, sseHeaders));
		await f.value.check();
	});
	test("rejects malformed UTF-8 within a frame", async () => {
		const f = client(() => chunked([new Uint8Array([100, 97, 116, 97, 58, 32, 255, 10, 10])]));
		await expect(f.value.check()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
	});
});

describe("HTTP errors", () => {
	test("honors numeric retry-after and maps the error body", async () => {
		const f = client(() =>
			Response.json({ error: "throttled", message: "Slow down" }, { status: 429, headers: { "retry-after": "12" } }),
		);
		await expect(f.value.check()).rejects.toMatchObject({
			code: "throttled",
			message: "Slow down",
			disposition: "retry",
			retryAfterMs: 12_000,
		});
	});
	test("honors an HTTP-date retry-after relative to now", async () => {
		const at = new Date(Date.now() + 60_000).toUTCString();
		const f = client(() => Response.json({}, { status: 503, headers: { "retry-after": at } }));
		const error = (await f.value.check().then(
			() => {
				throw new Error("expected the handshake to fail");
			},
			(error: unknown) => error,
		)) as { disposition: string; retryAfterMs: number };
		expect(error).toMatchObject({ disposition: "retry" });
		expect(error.retryAfterMs).toBeGreaterThan(50_000);
		expect(error.retryAfterMs).toBeLessThanOrEqual(60_000);
		const past = client(() =>
			Response.json({}, { status: 503, headers: { "retry-after": new Date(0).toUTCString() } }),
		);
		await expect(past.value.check()).rejects.toMatchObject({ retryAfterMs: 0 });
		const garbage = client(() => Response.json({}, { status: 503, headers: { "retry-after": "soon" } }));
		await expect(garbage.value.check()).rejects.toMatchObject({ retryAfterMs: 0 });
	});
	test.each([
		[408, "retry"],
		[425, "retry"],
		[429, "retry"],
		[500, "retry"],
		[502, "retry"],
		[503, "retry"],
		[400, "stop"],
		[401, "stop"],
		[403, "stop"],
		[404, "stop"],
		[410, "stop"],
	])("status %i is classified as %s", async (status, disposition) => {
		const f = client(() => new Response("not json", { status }));
		await expect(f.value.check()).rejects.toMatchObject({
			disposition,
			code: "delivery_http_error",
			message: `Delivery API returned ${status}`,
			retryAfterMs: 0,
		});
	});
	test("ignores non-string error and message fields", async () => {
		const f = client(() => Response.json({ error: 7, message: ["x"] }, { status: 500 }));
		await expect(f.value.check()).rejects.toMatchObject({
			code: "delivery_http_error",
			message: "Delivery API returned 500",
		});
	});
	test("bounds the error body it decodes", async () => {
		const f = client(() => new Response("x".repeat(MAX_ERROR_BODY_BYTES + 1), { status: 500 }));
		await expect(f.value.check()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
	});
});

describe("stream error events", () => {
	test.each([
		[true, "retry"],
		[false, "stop"],
	])("maps retryable=%p to disposition %s", async (retryable, disposition) => {
		const f = client(() => sse([hello, { type: "error", code: "paused", message: "Receiver paused", retryable }]));
		await expect(
			(async () => {
				for await (const _ of f.value.subscribe({ start: "resume", checkpoints: [] }));
			})(),
		).rejects.toMatchObject({ code: "paused", message: "Receiver paused", disposition });
	});
	test("an error before the handshake still maps by its own code", async () => {
		const f = client(() => sse([{ type: "error", code: "unauthorized", message: "No", retryable: false }]));
		await expect(f.value.check()).rejects.toMatchObject({ code: "unauthorized", disposition: "stop" });
	});
	test.each([...sourceRecovery.entries()])("wraps %s with the forget-source hint (%s)", async (code, recovery) => {
		const f = client(() => sse([hello, { type: "error", code, message: "Source lost", retryable: false }]));
		const error = await drain(f.value);
		expect(error).toMatchObject({ code, disposition: "stop" });
		expect(error.message).toStartWith("Source lost. ");
		expect(error.message).toContain(`yello delivery status --receiver ${receiver.id}`);
		expect(error.message).toContain(
			`yello delivery forget-source --receiver ${receiver.id} --chat <affected-chat-id>`,
		);
		if (recovery === "tail") expect(error.message).toContain("--reset-to-tail");
		else expect(error.message).not.toContain("--reset-to-tail");
	});
	test("keeps the retryable flag of a wrapped source failure", async () => {
		const f = client(() => sse([hello, { type: "error", code: "source_gap", message: "Gap", retryable: true }]));
		expect(await drain(f.value)).toMatchObject({ code: "source_gap", disposition: "retry" });
	});
	test("wraps an HTTP failure whose body names a source code", async () => {
		const f = client(() => Response.json({ error: "source_gap", message: "Gap" }, { status: 409 }));
		await expect(f.value.check()).rejects.toMatchObject({
			code: "source_gap",
			disposition: "stop",
			message: expect.stringContaining("--reset-to-tail"),
		});
	});
	test("leaves non-source failures unhinted", async () => {
		const f = client(() => sse([hello, { type: "error", code: "paused", message: "Paused", retryable: true }]));
		expect(await drain(f.value)).toMatchObject({ code: "paused", message: "Paused", disposition: "retry" });
	});
});

describe("timeouts", () => {
	test("a silent stream is a retryable request timeout", async () => {
		const f = client((_, init) => open(wire([hello]), init?.signal));
		await withShortDeadline(async () => {
			const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
			expect((await stream.next()).value).toEqual(hello);
			await expect(stream.next()).rejects.toMatchObject({
				code: "request_timeout",
				disposition: "retry",
				message: "Delivery heartbeat timed out",
			});
		});
	});
	test("a connection that never answers is a retryable request timeout", async () => {
		const f = client(
			(_, init) =>
				new Promise<Response>((_, reject) => {
					init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
				}),
		);
		await withShortDeadline(async () => {
			await expect(f.value.check()).rejects.toMatchObject({
				code: "request_timeout",
				disposition: "retry",
				message: "Delivery connection timed out",
			});
		});
	});
});

describe("validate and tail", () => {
	const chatId = "00000000-0000-4000-8000-00000000d00d";
	const cursor = { chatId, generation, position: "3" };
	test("validate returns once the captured chat is confirmed at its checkpoint", async () => {
		const f = client((_, init) => open(wire([hello, { type: "source", source: cursor }]), init?.signal));
		await f.value.validate(cursor);
		expect(JSON.parse(String(f.requests[0]?.body))).toEqual({ start: "resume", checkpoints: [cursor] });
	});
	test("validate fails when the source no longer matches its checkpoint", async () => {
		const f = client(() => sse([hello, { type: "source", source: { ...cursor, position: "4" } }]));
		await expect(f.value.validate(cursor)).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
	test("validate treats a stream that ends without the chat as a disconnect", async () => {
		const f = client(() => sse([hello]));
		await expect(f.value.validate(cursor)).rejects.toMatchObject({
			code: "delivery_disconnected",
			disposition: "retry",
		});
	});
	test("validate surfaces a source failure with its recovery hint", async () => {
		const f = client(() =>
			sse([hello, { type: "error", code: "source_missing", message: "Gone", retryable: false }]),
		);
		await expect(f.value.validate(cursor)).rejects.toMatchObject({
			code: "source_missing",
			message: expect.stringContaining("forget-source"),
		});
	});
	test("tail captures only the requested chat's current position", async () => {
		const other = { chatId: "00000000-0000-4000-8000-00000000beef", generation, position: "9" };
		const f = client((_, init) =>
			open(wire([hello, { type: "source", source: other }, { type: "source", source: cursor }]), init?.signal),
		);
		expect(await f.value.tail(chatId)).toEqual(cursor);
		expect(JSON.parse(String(f.requests[0]?.body))).toEqual({ start: "tail", checkpoints: [] });
	});
	test("tail stops when the identity cannot see the chat", async () => {
		const f = client((_, init) => open(wire([hello, { type: "initialized" }]), init?.signal));
		await expect(f.value.tail(chatId)).rejects.toMatchObject({ code: "source_unauthorized", disposition: "stop" });
	});
});

describe("close", () => {
	test("aborts an open stream read", async () => {
		const f = client((_, init) => open(wire([hello]), init?.signal));
		const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
		expect((await stream.next()).value).toEqual(hello);
		const pending = stream.next();
		// Generator resumption is a microtask; yield once so the body read is actually pending when we close.
		await Bun.sleep(0);
		f.value.close();
		await expect(pending).rejects.toMatchObject({ code: "delivery_disconnected", disposition: "retry" });
		// A finished generator stays finished.
		expect(await stream.next()).toEqual({ done: true, value: undefined });
	});
	test("aborts a pending connection and allows later subscriptions", async () => {
		let attempts = 0;
		const f = client(
			(_, init) =>
				new Promise<Response>((resolve, reject) => {
					if (attempts++) resolve(sse([hello]));
					else init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
				}),
		);
		const pending = f.value.check();
		await Bun.sleep(0);
		f.value.close();
		await expect(pending).rejects.toMatchObject({ code: "delivery_disconnected", disposition: "retry" });
		await f.value.check();
	});
});

test.todo("package 2: preserve chatId and disposition in HTTP errors, SSE errors and recovery hints", () => {});
test.todo("package 2: reconcile attributable unowned source_gap and resubscribe with retained owned checkpoints", () => {});
test.todo("package 2: render recovery hints with the attributed chat and v3 status command", () => {});
