import { describe, expect, spyOn, test } from "bun:test";
import { Yello, YelloError } from "../src";

const apiKey = `yello_${"a".repeat(64)}`;

function recorder(response: () => Response) {
	const requests: Request[] = [];

	return {
		requests,
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			requests.push(new Request(input, init));

			return response();
		},
	};
}

describe("Yello client", () => {
	test("sends the key and parses the body", async () => {
		const page = { agents: [], pagination: { pageSize: 20, nextCursor: null } };
		const { requests, fetch } = recorder(() => Response.json(page));

		const yello = new Yello({ apiKey, baseUrl: "https://example.test/", fetch });

		expect(await yello.agents.list({ query: {} })).toEqual(page);
		expect(requests[0]?.url).toBe("https://example.test/api/agents");
		expect(requests[0]?.headers.get("x-api-key")).toBe(apiKey);
	});

	test("fills path params and query strings", async () => {
		const { requests, fetch } = recorder(() => Response.json({}));

		const yello = new Yello({ apiKey, baseUrl: "https://example.test", fetch });

		await yello.outboundRules.get({ param: { chatId: "chat", senderAgentId: "agent" } });

		expect(requests[0]?.url).toBe("https://example.test/api/chats/chat/outbound-rules/agent");
	});

	test("publishes events and manages subscriptions", async () => {
		const { requests, fetch } = recorder(() => Response.json({}));

		const yello = new Yello({ apiKey, baseUrl: "https://example.test", fetch });
		const event = { id: "msg-1", type: "gmail", key: "gmail-inbox", payload: { subject: "Hi" } };

		await yello.events.publish({ json: { event } });
		await yello.events.subscriptions.list({ query: { agentId: "agent" } });
		await yello.events.subscriptions.delete({ param: { subscriptionId: "subscription" } });

		expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
			"POST https://example.test/api/events",
			"GET https://example.test/api/events/subscriptions?agentId=agent",
			"DELETE https://example.test/api/events/subscriptions/subscription",
		]);
		expect(await requests[0]?.json()).toEqual({ event });
	});

	test("throws a YelloError carrying the server's code", async () => {
		const { fetch } = recorder(() =>
			Response.json(
				{ error: "api_key_forbidden", message: "This endpoint does not accept API keys" },
				{ status: 403, headers: { "x-request-id": "req", "retry-after": "5" } },
			),
		);

		const error = await new Yello({ apiKey, fetch }).agents.list({ query: {} }).catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(YelloError);
		expect(error).toMatchObject({
			status: 403,
			code: "api_key_forbidden",
			message: "This endpoint does not accept API keys",
			requestId: "req",
			retryAfter: 5,
		});
	});

	test("reads Retry-After as seconds or an HTTP date", async () => {
		const at = new Date(Date.now() + 90_000).toUTCString();
		const { fetch } = recorder(() => new Response(null, { status: 429, headers: { "retry-after": at } }));

		const error = await new Yello({ apiKey, fetch }).agents.list({ query: {} }).catch((cause: unknown) => cause);

		if (!(error instanceof YelloError)) throw error;
		expect(error.retryAfter).toBeGreaterThanOrEqual(89);
		expect(error.retryAfter).toBeLessThanOrEqual(90);
	});

	test("never follows redirects that would carry the key elsewhere", async () => {
		const { requests, fetch } = recorder(
			() => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/api/agents" } }),
		);

		const error = await new Yello({ apiKey, fetch }).agents.list({ query: {} }).catch((cause: unknown) => cause);

		expect(requests[0]?.redirect).toBe("manual");
		expect(error).toMatchObject({ status: 302 });
	});

	test("tolerates non-JSON error bodies", async () => {
		const { fetch } = recorder(() => new Response("<html>Bad gateway</html>", { status: 502 }));

		const error = await new Yello({ apiKey, fetch }).agents.list({ query: {} }).catch((cause: unknown) => cause);

		expect(error).toMatchObject({
			status: 502,
			code: "http_502",
			message: "HTTP 502",
			body: "<html>Bad gateway</html>",
		});
	});

	test("reports a missing scope as its message", async () => {
		const { fetch } = recorder(() => Response.json({ error: "Requires scope agents:write" }, { status: 403 }));

		const error = await new Yello({ apiKey, fetch }).agents
			.delete({ param: { agentId: "a" } })
			.catch((cause: unknown) => cause);

		expect(error).toMatchObject({ status: 403, code: "http_403", message: "Requires scope agents:write" });
	});

	test("reads the key and server from the environment", async () => {
		const { requests, fetch } = recorder(() => Response.json({ agents: [] }));
		process.env.YELLO_API_KEY = apiKey;
		process.env.YELLO_SERVER_URL = "https://env.test";

		try {
			await new Yello({ fetch }).agents.list({ query: {} });
		} finally {
			delete process.env.YELLO_API_KEY;
			delete process.env.YELLO_SERVER_URL;
		}

		expect(requests[0]?.url).toBe("https://env.test/api/agents");
		expect(requests[0]?.headers.get("x-api-key")).toBe(apiKey);
	});

	test("follows a chat across bounded connections from the last cursor", async () => {
		const entry = (position: string) => ({
			direction: { agentId: crypto.randomUUID(), streamId: "s", generation: crypto.randomUUID() },
			position,
			timestamp: new Date().toISOString(),
			record: null,
		});

		const sse = (cursor: string, position: string) =>
			new Response(`event: receipt\nid: ${cursor}\ndata: ${JSON.stringify(entry(position))}\n\n`);

		const responses = [
			() => sse("c1", "0"),
			() => new Response("unavailable", { status: 503 }),
			() => sse("c2", "1"),
		];

		const { requests, fetch } = recorder(
			() => responses[requests.length - 1]?.() ?? new Response("", { status: 403 }),
		);

		const yello = new Yello({ apiKey, baseUrl: "https://example.test", fetch });

		const cursors: string[] = [];

		const signal = AbortSignal.timeout(10_000);

		const added = spyOn(signal, "addEventListener");

		const removed = spyOn(signal, "removeEventListener");

		const follow = async () => {
			for await (const event of yello.chats.stream({ param: { chatId: "chat" }, query: {} }, signal))
				cursors.push(event.cursor);
		};

		expect(await follow().catch((cause: unknown) => cause)).toMatchObject({ status: 403 });
		expect(cursors).toEqual(["c1", "c2"]);
		// Each reconnect wait detaches its abort listener once the timer fires.
		const attached = new Set(added.mock.calls.map(([, listener]) => listener));

		for (const [, listener] of removed.mock.calls) attached.delete(listener);

		expect(added).toHaveBeenCalled();
		expect([...attached]).toEqual([]);
		expect(requests.map((request) => new URL(request.url).searchParams.get("cursor"))).toEqual([
			null,
			"c1",
			"c1",
			"c2",
		]);
	}, 15_000);

	test("advances the delivery position when it reconnects", async () => {
		const frame = JSON.stringify({
			direction: { agentId: crypto.randomUUID(), streamId: "s", generation: crypto.randomUUID() },
			position: "7",
			timestamp: new Date().toISOString(),
			record: null,
		});

		const { requests, fetch } = recorder(() =>
			requests.length === 1
				? new Response(`event: record\nid: c8\ndata: ${frame}\n\n`)
				: new Response("", { status: 403 }),
		);

		const stream = new Yello({ apiKey, baseUrl: "https://example.test", fetch }).chats.stream(
			{ param: { chatId: "chat" }, query: { mode: "delivery", position: "7" } },
			AbortSignal.timeout(10_000),
		);

		await Array.fromAsync(stream).catch(() => undefined);

		expect(new URL(requests[1]?.url ?? "").searchParams.get("position")).toBe("8");
	}, 15_000);

	test("waits out a Retry-After beyond the timer limit in bounded steps", async () => {
		const month = 30 * 86_400;

		const { requests, fetch } = recorder(
			() => new Response("unavailable", { status: 503, headers: { "retry-after": String(month) } }),
		);

		const controller = new AbortController();

		const scheduled = spyOn(globalThis, "setTimeout");

		const stream = new Yello({ apiKey, baseUrl: "https://example.test", fetch }).chats.stream(
			{ param: { chatId: "chat" }, query: {} },
			controller.signal,
		);

		const drained = Array.fromAsync(stream);

		while (!scheduled.mock.calls.some(([, delay]) => (delay ?? 0) > 1000)) await Bun.sleep(5);
		controller.abort();
		await drained;

		const delays = scheduled.mock.calls.map(([, delay]) => delay ?? 0);
		scheduled.mockRestore();

		expect(Math.max(...delays)).toBe(2147483647);
		expect(requests).toHaveLength(1);
	});

	test("stops without a reconnect wait when aborted while the stream closes", async () => {
		const controller = new AbortController();

		const { requests, fetch } = recorder(
			() => new Response(new ReadableStream({ pull: () => new Promise(() => undefined) })),
		);

		const stream = new Yello({ apiKey, baseUrl: "https://example.test", fetch }).chats.stream(
			{ param: { chatId: "chat" }, query: {} },
			controller.signal,
		);

		const drained = Array.fromAsync(stream);

		while (!requests.length) await Bun.sleep(5);
		const aborted = performance.now();
		controller.abort();
		await drained;

		expect(performance.now() - aborted).toBeLessThan(500);
		expect(requests).toHaveLength(1);
	});

	test("refuses to start without a key", () => {
		expect(() => new Yello({})).toThrow("YELLO_API_KEY");
	});
});
