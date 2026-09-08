import { afterEach, describe, expect, test } from "bun:test";
import { AgentAuthClient } from "@auth/agent";
import { isTransientError, parseRetryAfter, YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";

describe("agent API client", () => {
	test("uses the injected fetch transport and narrowly scopes normal and streaming JWTs", async () => {
		const signed: unknown[] = [];
		const requests: Array<{ url: string; authorization: string | null; internalScope: string | null }> = [];
		const auth = new AgentAuthClient();
		afterEach(() => auth.destroy());
		auth.signJwt = async (options) => {
			signed.push(options);
			return { token: "signed-token", expiresAt: Date.now() + 60_000, expires_in: 60 };
		};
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
