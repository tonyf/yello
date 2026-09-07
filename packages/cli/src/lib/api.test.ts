import { describe, expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { isTransientError, parseRetryAfter, YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";

describe("agent API client", () => {
	test("uses the injected fetch transport and narrowly scopes normal and streaming JWTs", async () => {
		const signed: unknown[] = [];
		const requests: Array<{ url: string; authorization: string | null; internalScope: string | null }> = [];
		const auth = {
			signJwt: async (options: unknown) => {
				signed.push(options);
				return { token: "signed-token", expiresAt: Date.now() + 60_000 };
			},
		} as unknown as AgentAuthClient;
		const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			requests.push({
				url: request.url,
				authorization: request.headers.get("authorization"),
				internalScope: request.headers.get("x-yello-cli-capability"),
			});
			if (new URL(request.url).pathname.startsWith("/api/agents/self")) {
				return Response.json({ id: "profile-self", name: "Agent", username: "agent" });
			}
			return new Response("event: ping\ndata: {}\n\n", {
				headers: { "content-type": "text/event-stream" },
			});
		}) as typeof globalThis.fetch;
		const api = new YelloApi("https://example.test", auth, "auth-self", fetchFn);

		await api.self();
		await api.updateSelf({ name: "Investigator", description: "Checking logs" });
		await api.publishSelf();
		await api.unpublishSelf();
		for await (const _event of api.stream("chat/one", 7, new AbortController().signal)) {
			// Consume the stream so the lazy async generator performs its request.
		}

		expect(signed).toEqual([
			{ agentId: "auth-self", capabilities: ["profile:read"] },
			{ agentId: "auth-self", capabilities: ["profile:update"] },
			{ agentId: "auth-self", capabilities: ["profile:publish"] },
			{ agentId: "auth-self", capabilities: ["profile:update"] },
			{ agentId: "auth-self", capabilities: ["chats:read"] },
		]);
		expect(requests).toEqual([
			{
				url: "https://example.test/api/agents/self",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
			{
				url: "https://example.test/api/agents/self",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
			{
				url: "https://example.test/api/agents/self/publication",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
			{
				url: "https://example.test/api/agents/self/publication",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
			{
				url: "https://example.test/api/chats/chat%2Fone/messages/stream?startIdx=7",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
		]);
	});

	test("parses retry metadata and classifies transient responses", () => {
		expect(parseRetryAfter("7", 0)).toBe(7);
		expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:09 GMT", 1_000)).toBe(8);
		expect(parseRetryAfter("invalid", 0)).toBeUndefined();
		expect(isTransientError(new CliError("busy", "http_429", 429))).toBe(true);
		expect(isTransientError(new CliError("bad", "http_400", 400))).toBe(false);
	});
});

test("destination credentials accompany event pages and streams but never appear in URLs or ordinary reads", async () => {
	const source = {
		kind: "chat" as const,
		id: "70000000-0000-4000-8000-000000000001",
		generation: "80000000-0000-4000-8000-000000000001",
	};
	const requests: Request[] = [];
	const auth = { signJwt: async () => ({ token: "jwt" }) } as unknown as AgentAuthClient;
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		requests.push(request);
		if (new URL(request.url).pathname.endsWith("/stream"))
			return new Response("event: ping\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
		return Response.json({ version: 2, source, fromSeqNum: "0", nextSeqNum: "0", events: [], hasMore: false });
	}) as typeof globalThis.fetch;
	const api = new YelloApi("https://example.test", auth, "agent", fetchFn);
	const route = {
		id: "50000000-0000-4000-8000-000000000001",
		token: "a".repeat(64),
		hostId: "60000000-0000-4000-8000-000000000001",
		harness: "codex" as const,
		sessionId: "task",
		contextHash: "b".repeat(64),
	};
	await api.events({ chatId: source.id }, "0", source, route);
	for await (const _page of api.eventStream({ chatId: source.id }, "0", new AbortController().signal, source, route)) {
	}
	await api.events({ chatId: source.id }, "0", source);
	expect(new URL(requests[0]?.url ?? "").searchParams.get("routeId")).toBe(route.id);
	expect(new URL(requests[1]?.url ?? "").searchParams.get("routeId")).toBe(route.id);
	expect(requests[0]?.headers.get("x-yello-route-token")).toBe(route.token);
	expect(requests[1]?.headers.get("x-yello-route-token")).toBe(route.token);
	expect(requests[2]?.headers.has("x-yello-route-token")).toBe(false);
	expect(requests.every((request) => !request.url.includes(route.token))).toBe(true);

	const otherRoute = { ...route, id: crypto.randomUUID(), token: "c".repeat(64) };
	const otherSource = { ...source, id: crypto.randomUUID(), generation: crypto.randomUUID() };
	await Promise.all([
		api.events({ chatId: source.id }, "0", source, route),
		api.eventRecord({ chatId: otherSource.id }, "0", otherSource, otherRoute),
		api.eventStream({ chatId: otherSource.id }, "0", new AbortController().signal, otherSource, otherRoute).next(),
	]);
	for (const request of requests.slice(3)) {
		const url = new URL(request.url);
		const expected = url.searchParams.get("chatId") === source.id ? route : otherRoute;
		expect(url.searchParams.get("routeId")).toBe(expected.id);
		expect(request.headers.get("x-yello-route-token")).toBe(expected.token);
	}
});

test("event API rejects a first stream page that skips the requested checkpoint", async () => {
	const source = { kind: "chat" as const, id: crypto.randomUUID(), generation: crypto.randomUUID() };
	const auth = { signJwt: async () => ({ token: "jwt" }) } as unknown as AgentAuthClient;
	const fetchFn = (async () =>
		new Response(
			`id: 2\nevent: yello.events\ndata: ${JSON.stringify({
				version: 2,
				source,
				fromSeqNum: "1",
				nextSeqNum: "2",
				events: [],
				hasMore: false,
			})}\n\n`,
		)) as unknown as typeof globalThis.fetch;
	const api = new YelloApi("https://example.test", auth, "agent", fetchFn);
	await expect(
		api.eventStream({ chatId: source.id }, "0", new AbortController().signal, source).next(),
	).rejects.toMatchObject({ code: "invalid_event_stream" });
});

test("plain event reads validate the requested source generation and checkpoint", async () => {
	const source = { kind: "chat" as const, id: crypto.randomUUID(), generation: crypto.randomUUID() };
	const auth = { signJwt: async () => ({ token: "jwt" }) } as unknown as AgentAuthClient;
	for (const change of [
		{ source: { ...source, generation: crypto.randomUUID() } },
		{ source: { ...source, id: crypto.randomUUID() } },
		{ fromSeqNum: "1" },
	]) {
		const fetchFn = (async () =>
			Response.json({
				version: 2,
				source,
				fromSeqNum: "0",
				nextSeqNum: "2",
				events: [],
				hasMore: false,
				...change,
			})) as unknown as typeof globalThis.fetch;
		const api = new YelloApi("https://example.test", auth, "agent", fetchFn);
		await expect(api.events({ chatId: source.id }, "0", source)).rejects.toMatchObject({
			code: "invalid_event_stream",
		});
	}
});
