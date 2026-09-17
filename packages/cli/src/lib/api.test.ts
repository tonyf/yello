import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentAuthClient, generateKeypair } from "@auth/agent";
import { DirectionalStreamError } from "@yellobook/server/directional-protocol";
import { FileAgentStorage } from "@/lib/agent-storage";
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

test.each(["missing", "pending", "denied", "revoked", "active"] as const)(
	"presence requests never start authorization through the real Agent Auth SDK with grant state %s",
	async (status) => {
		const directory = mkdtempSync(join(tmpdir(), "yello-presence-grant-"));
		const storage = new FileAgentStorage(join(directory, "state.json"));
		const requests: string[] = [];
		let approvals = 0;

		const transport = Object.assign(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push(new Request(input, init).url);

				return Response.json({ available: true, asOf: new Date().toISOString(), snapshots: [] });
			},
			{ preconnect: fetch.preconnect },
		);

		const auth = new AgentAuthClient({
			storage,
			fetch: transport,
			onApprovalRequired: () => {
				approvals++;
			},
		});

		try {
			await storage.setAgentConnection("runtime", {
				agentId: "runtime",
				hostId: "host",
				providerName: "Yello",
				issuer: "https://fixture.test/api/auth",
				mode: "delegated",
				agentKeypair: await generateKeypair(),
				capabilityGrants: status === "missing" ? [] : [{ capability: "presence:read", status }],
				createdAt: Date.now(),
			});
			const original = readFileSync(storage.file, "utf8");
			const api = new YelloApi("https://fixture.test", auth, "runtime", transport);
			const peerId = crypto.randomUUID();

			if (status === "active") {
				expect((await api.presenceSnapshots([peerId])).available).toBe(true);
				expect(requests).toEqual([`https://fixture.test/api/presence/snapshots?agentIds=${peerId}`]);
			} else {
				await expect(api.presenceSnapshots([peerId])).rejects.toMatchObject({ code: "capability_not_granted" });
				expect(requests).toEqual([]);
			}

			expect(approvals).toBe(0);
			expect(readFileSync(storage.file, "utf8")).toBe(original);
		} finally {
			auth.destroy();
			rmSync(directory, { recursive: true, force: true });
		}
	},
);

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
	const urls: string[] = [];

	const auth = {
		signJwt: async (input: unknown) => {
			signed.push(input);

			return { token: "test" };
		},
	} as unknown as AgentAuthClient;

	const transport = Object.assign(
		async (input: Parameters<typeof fetch>[0]) => {
			urls.push(String(input));

			return Response.json({ data: [], cursor: null });
		},
		{
			preconnect: fetch.preconnect,
		},
	);

	const api = new YelloApi("https://test.example", auth, "selected", transport);
	await api.discoveryPage("opaque-cursor");
	expect(new URL(urls[0]!).searchParams.get("limit")).toBe("500");
	expect(new URL(urls[0]!).searchParams.get("cursor")).toBe("opaque-cursor");
	await api.discoveryPeers([crypto.randomUUID()]);
	expect(signed).toEqual([
		{ agentId: "selected", capabilities: ["chats:list"] },
		{ agentId: "selected", capabilities: ["chats:list", "profile:read"] },
	]);
});

test("swarm SSE signs the selected agent with swarms:read, parses fragmented hints, and cancels its reader", async () => {
	const signed: unknown[] = [];

	const auth = {
		signJwt: async (scope: unknown) => {
			signed.push(scope);

			return { token: "swarm-token" };
		},
	} as unknown as AgentAuthClient;

	let cancelled = false;
	let request: Request | undefined;

	const api = new YelloApi("https://example.test", auth, "selected-agent", (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		request = new Request(input, init);

		return new Response(
			new ReadableStream({
				start(controller) {
					for (const chunk of [
						"event: ready\r",
						"\ndata: {}\r\n\r\n: heartbeat\n\n",
						'event: swarm_changed\ndata: {"changes":[]}\n\n',
					])
						controller.enqueue(new TextEncoder().encode(chunk));
				},
				cancel() {
					cancelled = true;
				},
			}),
			{ headers: { "content-type": "text/event-stream" } },
		);
	}) as typeof fetch);

	const lifetime = new AbortController();
	let hints = 0;

	for await (const _ of api.swarmEvents("swarm/one", lifetime.signal)) if (++hints === 2) lifetime.abort();
	expect(hints).toBe(2);
	expect(signed).toEqual([{ agentId: "selected-agent", capabilities: ["swarms:read"] }]);
	expect(request?.url).toBe("https://example.test/api/swarms/swarm%2Fone/notifications/events");
	expect(request?.headers.get("authorization")).toBe("Bearer swarm-token");
	expect(request?.headers.get("accept")).toBe("text/event-stream");
	expect(cancelled).toBe(true);
});

test("public visibility with an organization signs both publication and sharing grants", async () => {
	const signJwt = async (options: { capabilities: string[] }) => {
		expect(options.capabilities).toEqual(["profile:publish", "profile:share"]);

		return { token: "agent-token" };
	};

	const sharing = { visibility: "public" as const, organizationId: "00000000-0000-4000-8000-000000000005" };

	const api = new YelloApi("https://example.test", { signJwt } as unknown as AgentAuthClient, "agent", (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		const request = new Request(input, init);
		expect(request.url).toBe("https://example.test/api/agents/self/visibility");
		expect(request.headers.get("authorization")).toBe("Bearer agent-token");
		expect(await request.json()).toEqual(sharing);

		return Response.json(sharing);
	}) as typeof fetch);

	expect(await api.changeVisibility(sharing)).toMatchObject(sharing);
});

test("outbound rule errors preserve all failed rules and retry metadata", async () => {
	const chatId = crypto.randomUUID(),
		senderAgentId = crypto.randomUUID();

	const body = {
		error: "outbound_rule_rejected",
		message: "Message not sent",
		chatId,
		senderAgentId,
		operationId: crypto.randomUUID(),
		evaluationId: crypto.randomUUID(),
		policyRevision: 7,
		mutation: "none",
		retryable: false,
		nextAction: "revise_message_or_contact_owner",
		failedRules: ["Pricing", "Scope"].map((title) => ({
			id: crypto.randomUUID(),
			title,
			instruction: "Owner requirement",
			outcome: "violates",
			reasonCode: "rule_violated",
			confidence: 1,
			probabilities: { complies: 0, violates: 1, insufficient_context: 0 },
		})),
	};

	// SAFETY: This transport test calls only signJwt on the auth client.
	const auth = {
		signJwt: async () => ({ token: "fixture", expiresAt: Date.now() + 60_000 }),
	} as unknown as AgentAuthClient;

	const fetchFn: typeof globalThis.fetch = Object.assign(
		async (input: RequestInfo | URL) => {
			expect(String(input)).toContain(`/outbound-rules/${senderAgentId}`);

			return Response.json(body, { status: 403, headers: { "Retry-After": "60", "x-request-id": "request" } });
		},
		{ preconnect() {} },
	);

	const api = new YelloApi("https://example.test", auth, "runtime", fetchFn);

	try {
		await api.outboundRules(chatId, senderAgentId);
		throw new Error("Expected rejection");
	} catch (error) {
		expect(error).toBeInstanceOf(CliError);
		expect(error).toMatchObject({
			code: body.error,
			status: 403,
			details: body,
			retryAfterSeconds: 60,
			requestId: "request",
		});
		expect(String(error)).toContain("Pricing");
		expect(String(error)).toContain("Scope");
	}
});
