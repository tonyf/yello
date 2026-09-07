import { describe, expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { HttpDeliveryClient } from "./client";
import type { Receiver } from "./types";

const receiver: Receiver = {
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
