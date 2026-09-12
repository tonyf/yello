import { describe, expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { DirectionalStreamError } from "@yellobook/server/directional-protocol";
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

			return new Response(": ping\n\n", {
				headers: { "content-type": "text/event-stream" },
			});
		}) as typeof globalThis.fetch;

		const api = new YelloApi("https://example.test", auth, "auth-self", fetchFn);

		await api.self();
		await api.updateSelf({ name: "Investigator", description: "Checking logs" });
		await api.publishSelf();
		await api.unpublishSelf();

		for await (const _event of api.stream("chat/one", { cursor: "resume" }, new AbortController().signal)) {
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
				url: "https://example.test/api/chats/chat%2Fone/messages/stream?cursor=resume",
				authorization: "Bearer signed-token",
				internalScope: null,
			},
		]);
	});

	test("parses retry metadata and classifies transient responses", () => {
		expect(parseRetryAfter("7", 0)).toBe(7);
		expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:09 GMT", 1_000)).toBe(8);
		expect(parseRetryAfter("invalid", 0)).toBeUndefined();
		expect(parseRetryAfter("9".repeat(400), 0)).toBeUndefined();
		expect(isTransientError(new CliError("busy", "http_429", 429))).toBe(true);
		expect(isTransientError(new CliError("bad", "http_400", 400))).toBe(false);
	});
});

for (const changeDuringSigning of [false, true]) {
	test(`API mutations recheck selection after preflight (during signing: ${changeDuringSigning})`, async () => {
		let current = true;
		let calls = 0;
		let signing = 0;

		const auth = {
			signJwt: async () => {
				signing++;

				if (changeDuringSigning && signing > 1) current = false;

				return { token: "token" };
			},
		} as unknown as AgentAuthClient;

		const api = new YelloApi(
			"https://example.test",
			auth,
			"runtime",
			(async () => {
				calls++;

				return Response.json({ id: "profile" });
			}) as unknown as typeof fetch,
			() => {
				if (!current) throw new CliError("Selection changed", "assignment_changed");
			},
		);

		await api.self();

		if (!changeDuringSigning) current = false;
		await expect(api.updateSelf({ name: "After approval" })).rejects.toMatchObject({ code: "assignment_changed" });
		await expect(api.publishSelf()).rejects.toMatchObject({ code: "assignment_changed" });
		expect(calls).toBe(1);
	});
}

test("only transient directional SSE errors reconnect", () => {
	expect(isTransientError(new DirectionalStreamError("stream_failed"))).toBe(true);
	expect(isTransientError(new DirectionalStreamError("history_gap"))).toBe(false);
});

test("peer validation signs both required scopes while discovery alone stays narrowly scoped", async () => {
	const signed: unknown[] = [];

	const auth = {
		signJwt: async (input: unknown) => {
			signed.push(input);

			return { token: "test" };
		},
	} as unknown as AgentAuthClient;

	const transport = Object.assign(async () => Response.json({ data: [], cursor: null }), {
		preconnect: fetch.preconnect,
	});

	const api = new YelloApi("https://test.example", auth, "selected", transport);
	await api.discoveryPage();
	await api.discoveryPeers([crypto.randomUUID()]);
	expect(signed).toEqual([
		{ agentId: "selected", capabilities: ["chats:list"] },
		{ agentId: "selected", capabilities: ["chats:list", "profile:read"] },
	]);
});
