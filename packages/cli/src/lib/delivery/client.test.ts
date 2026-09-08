import { describe, expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { HttpDeliveryClient } from "./client";
import type { Receiver } from "./types";

const receiver: Receiver = {
	assignment: { contextKey: "codex:thread", revision: "revision" },
	id: "00000000-0000-4000-8000-000000000001",
	runtimeId: "00000000-0000-4000-8000-000000000002",
	identityId: "00000000-0000-4000-8000-000000000003",
	serverUrl: "https://example.test",
	handle: "owner/agent",
	endpoint: { harness: "codex", threadId: "thread", socketPath: "/tmp/control.sock" },
	replay: false,
	createdAt: 1,
};
function client(respond: (input: RequestInfo | URL, init?: RequestInit) => Response) {
	const scopes: unknown[] = [];
	const auth = {
		signJwt: async (scope: unknown) => {
			scopes.push(scope);
			return { token: "test-credential" };
		},
	} as unknown as Pick<AgentAuthClient, "signJwt">;
	const fetcher = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => respond(input, init), {
		preconnect: () => {},
	}) as typeof fetch;
	return { value: new HttpDeliveryClient(receiver, auth, fetcher), scopes };
}
describe("delivery HTTP boundary", () => {
	test("pins runtime credentials, requests both existing capabilities, and refuses redirects", async () => {
		const f = client((input, init) => {
			expect(String(input)).toBe("https://example.test/api/delivery/stream");
			expect(init?.redirect).toBe("manual");
			expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-credential");
			return response([{ type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId }]);
		});
		await f.value.check();
		expect(f.scopes).toEqual([{ agentId: receiver.runtimeId, capabilities: ["chats:list", "chats:read"] }]);
		const redirected = client(
			() => new Response(null, { status: 302, headers: { location: "https://different.test" } }),
		);
		await expect(redirected.value.check()).rejects.toMatchObject({ disposition: "stop" });
	});
	test("rejects a changed runtime instead of silently adopting it", async () => {
		const f = client(() =>
			response([{ type: "hello", identityId: receiver.identityId, runtimeId: crypto.randomUUID() }]),
		);
		await expect(f.value.check()).rejects.toMatchObject({ code: "receiver_identity_changed" });
	});
	test("honors server throttling and distinguishes revoked authorization", async () => {
		const f = client(() => Response.json({ error: "throttled" }, { status: 429, headers: { "retry-after": "12" } }));
		await expect(f.value.check()).rejects.toMatchObject({ disposition: "retry", retryAfterMs: 12_000 });
		const denied = client(() => Response.json(null, { status: 403 }));
		await expect(denied.value.check()).rejects.toMatchObject({ disposition: "stop" });
	});
	test("bounds decoded response size", async () => {
		const f = client(
			() => new Response("x".repeat(256 * 1024 + 1), { headers: { "content-type": "text/event-stream" } }),
		);
		await expect(f.value.check()).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
	test("rejects initialization that omits a saved source", async () => {
		const f = client(() =>
			response([
				{ type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId },
				{ type: "initialized" },
			]),
		);
		const stream = f.value.subscribe({
			start: "resume",
			checkpoints: [{ chatId: crypto.randomUUID(), generation: "2026-09-07T00:00:00.000Z", position: "0" }],
		});
		await stream.next();
		await expect(stream.next()).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
	test("decodes split UTF-8 and CRLF frames without using an event ID as a checkpoint", async () => {
		const hello = { type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId };
		const wire = new TextEncoder().encode(
			`data: ${JSON.stringify(hello)}\r\n\r\nevent: error\r\ndata: ${JSON.stringify({ type: "error", code: "test", message: "Paused ☀", retryable: true })}\r\n\r\n`,
		);
		let offset = 0;
		const f = client(
			() =>
				new Response(
					new ReadableStream({
						pull(controller) {
							if (offset === wire.length) controller.close();
							else controller.enqueue(wire.slice(offset, ++offset));
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				),
		);
		const events = f.value.subscribe({ start: "resume", checkpoints: [] });
		expect((await events.next()).value).toEqual(hello);
		await expect(events.next()).rejects.toMatchObject({ code: "test", message: "Paused ☀", disposition: "retry" });
	});
	test("never advances a requested checkpoint from the server's adjusted source", async () => {
		const cursor = { chatId: crypto.randomUUID(), generation: "2026-09-07T00:00:00.000Z", position: "5" };
		const f = client(() =>
			response([
				{ type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId },
				{ type: "source", source: { ...cursor, position: "10" } },
			]),
		);
		const events = f.value.subscribe({ start: "resume", checkpoints: [cursor] });
		await events.next();
		await expect(events.next()).rejects.toMatchObject({ code: "delivery_protocol_error" });
	});
});
function response(events: unknown[]) {
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function burst() {
	const source = { chatId: crypto.randomUUID(), generation: "2026-09-07T00:00:00.000Z" };
	return [
		{ type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId },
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
	const wire = expected.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
	expect(Buffer.byteLength(wire)).toBeGreaterThan(256 * 1024);
	const f = client(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode(wire));
						controller.close();
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			),
	);
	const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
	try {
		const observed = [];
		for (const _ of expected) observed.push((await stream.next()).value);
		expect(observed).toEqual(expected);
	} finally {
		await stream.return(undefined);
	}
});

test("delayed consumption of a real HTTP burst preserves every batch", async () => {
	const expected = burst();
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => response(expected) });
	const value = new HttpDeliveryClient({ ...receiver, serverUrl: server.url.origin }, {
		signJwt: async () => ({ token: "fixture" }),
	} as unknown as Pick<AgentAuthClient, "signJwt">);
	const stream = value.subscribe({ start: "resume", checkpoints: [] });
	try {
		const observed = [(await stream.next()).value];
		await Bun.sleep(1000); // Let HTTP buffer/coalesce while the receiver handles its pending receipt.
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
])("rejects an invalid %s frame after yielding earlier valid events", async (kind) => {
	const hello = { type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId };
	const prefix = new TextEncoder().encode(`data: ${JSON.stringify(hello)}\n\n`);
	const invalid = new TextEncoder().encode(`data: ${"x".repeat(64 * 1024 - 5)}${kind === "complete" ? "\n\n" : ""}`);
	const wire = new Uint8Array(prefix.length + invalid.length);
	wire.set(prefix);
	wire.set(invalid, prefix.length);
	const f = client(() => new Response(wire, { headers: { "content-type": "text/event-stream" } }));
	const stream = f.value.subscribe({ start: "resume", checkpoints: [] });
	try {
		expect((await stream.next()).value).toEqual(hello);
		await expect(stream.next()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
	} finally {
		await stream.return(undefined);
	}
});

test("rejects malformed UTF-8 within a frame", async () => {
	const f = client(
		() =>
			new Response(new Uint8Array([100, 97, 116, 97, 58, 32, 255, 10, 10]), {
				headers: { "content-type": "text/event-stream" },
			}),
	);
	await expect(f.value.check()).rejects.toMatchObject({ code: "delivery_protocol_error", disposition: "stop" });
});

test("accepts a maximum-size frame whose CRLF delimiter spans chunks", async () => {
	const hello = { type: "hello", identityId: receiver.identityId, runtimeId: receiver.runtimeId };
	const data = `\ndata: ${JSON.stringify(hello)}`;
	const frame = `:${" ".repeat(64 * 1024 - Buffer.byteLength(data) - 1)}${data}`;
	expect(Buffer.byteLength(frame)).toBe(64 * 1024);
	const chunks = [`${frame}\r\n\r`, "\n"];
	const f = client(
		() =>
			new Response(
				new ReadableStream({
					pull(controller) {
						const chunk = chunks.shift();
						if (chunk === undefined) controller.close();
						else controller.enqueue(new TextEncoder().encode(chunk));
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			),
	);
	await f.value.check();
});

test.each(["fetch", "body"])("%s I/O failures are explicitly retryable", async (boundary) => {
	const f = client(() => {
		if (boundary === "fetch") throw new TypeError("Network disconnected");
		return new Response(
			new ReadableStream({
				start(controller) {
					controller.error(new TypeError("Body disconnected"));
				},
			}),
			{ headers: { "content-type": "text/event-stream" } },
		);
	});
	await expect(f.value.check()).rejects.toMatchObject({ disposition: "retry", code: "delivery_disconnected" });
});

test.each([
	["garbage", 0],
	["1e308", 0],
	["", 0],
	["-3", 0],
	["2.5", 2500],
	["Thu, 01 Jan 1970 00:00:00 GMT", 0],
] as const)("Retry-After %s produces %s milliseconds", async (header, delay) => {
	const f = client(() => Response.json({}, { status: 429, headers: { "retry-after": header } }));
	await expect(f.value.check()).rejects.toMatchObject({ retryAfterMs: delay });
});
