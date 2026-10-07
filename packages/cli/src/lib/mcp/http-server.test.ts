import { afterEach, expect, test, spyOn } from "bun:test";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
	getOAuthProtectedResourceMetadataUrl,
} from "@modelcontextprotocol/server";
import { contentDigest } from "@yellobook/privacy";
import { createPiiReport } from "@yellobook/privacy/detect";
import { AGENT_CAPABILITY_NAMES } from "@yellobook/server/capabilities";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import {
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	HOSTED_MCP_GATEWAY_KEY_HEADER,
	HOSTED_MCP_METHOD_HEADER,
	type HostedMcpContext,
} from "@yellobook/server/hosted-mcp";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import { LocalMcpClient, localMcpConfig } from "./http-client";
import { createLocalMcpHttp } from "./http-server";

const config = {
	api: "https://api.test",
	resource: "https://local.test/mcp",
	issuer: "https://api.test/api/auth",
	gatewayKey: "synthetic-local-gateway-key-at-least-32-chars",
};

const endpoints: ReturnType<typeof createLocalMcpHttp>[] = [];

afterEach(async () => {
	for (const endpoint of endpoints.splice(0)) await endpoint.close();
});

function fixture(detector?: PiiDetector, managed = false) {
	const context: HostedMcpContext = {
		grantId: crypto.randomUUID(),
		agentId: crypto.randomUUID(),
		runtimeId: crypto.randomUUID(),
		resource: config.resource,
		scopes: [...AGENT_CAPABILITY_NAMES, "yello:events"],
	};

	const chatId = crypto.randomUUID();
	const [own, peer] = newDirectionalLayout(chatId, context.agentId, crypto.randomUUID()).directions;

	const received: Request[] = [],
		detections: string[] = [];

	let owner: { ownerId: string; context: string; generation: string; fencingToken: string } | null = null;

	let tail = "0",
		revoked = false,
		revalidationStatus: 401 | 403 | undefined,
		rpcFailure: string | undefined,
		loseAppend = false,
		rejectClaim = false;

	const fetchFn: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			received.push(request.clone());
			expect(new URL(request.url).origin).toBe(config.api);
			expect(request.redirect).toBe("manual");
			expect(request.headers.get(HOSTED_MCP_GATEWAY_KEY_HEADER)).toBe(config.gatewayKey);

			if (revoked) return Response.json({ error: "revoked" }, { status: 403 });

			if (revalidationStatus && received.length > 1)
				return Response.json({ error: "consent_required" }, { status: revalidationStatus });

			const path = new URL(request.url).pathname;

			if (path.endsWith("/context"))
				return Response.json({
					context,
					exchangeToken:
						request.headers.get("authorization")?.replace(/^(Bearer|YelloLocalExchange) /, "") ?? "exchange",
				});
			expect(JSON.parse(request.headers.get(HOSTED_MCP_BINDING_HEADER) ?? "null")).toEqual({
				grantId: context.grantId,
				agentId: context.agentId,
				runtimeId: context.runtimeId,
			});

			if (path.endsWith("/rpc")) {
				if (rpcFailure) return Response.json({ error: rpcFailure }, { status: 403 });

				const rpc = await request.json();

				return Response.json({
					jsonrpc: "2.0",
					id: rpc.id,
					result:
						rpc.method === "tools/call"
							? {
									structuredContent: {
										ok: true,
										data: {
											agent_id: context.agentId,
											agent: { id: context.agentId, name: "Cloud research", handle: "owner/cloud" },
										},
									},
								}
							: { events: [] },
				});
			}

			expect(request.headers.get(HOSTED_MCP_CAPABILITIES_HEADER)).not.toBeNull();

			if (path.endsWith("/delivery") && request.method === "GET")
				return Response.json({ own, peer, tail, peerTail: "0", receipt: null, owner });

			if (path.endsWith("/delivery/owner")) {
				if (rejectClaim) return Response.json({ error: "claim_rejected" }, { status: 403 });
				const claim = await request.json();
				expect(claim.expectedPosition).toBe(tail);
				expect(claim.expectedOwnerId).toBe(owner?.ownerId ?? null);
				owner = {
					ownerId: claim.ownerId,
					context: claim.context,
					generation: own.generation,
					fencingToken: crypto.randomUUID(),
				};
				tail = String(BigInt(tail) + 1n);

				return Response.json({ owner, nextPosition: tail });
			}

			if (path.endsWith("/messages") && request.method === "POST") {
				const operation = await request.json();
				expect(operation.receipt).toBeUndefined();
				expect(operation.expectedPosition).toBe(tail);
				expect(operation.message.pii.sha256).toBe(await contentDigest(operation.message.content));
				tail = String(BigInt(tail) + 1n);

				if (loseAppend) throw new Error("lost after commit");

				return Response.json({ nextPosition: tail });
			}

			if (path.endsWith("/evaluate")) {
				const body = await request.json();
				expect(body.pii.sha256).toBe(await contentDigest(body.content));

				return Response.json({ outcome: "allowed", policyRevision: 0, saved: true, results: [] });
			}

			if (path.endsWith("/posts") || path.endsWith("/brief")) {
				const body = await request.json();
				expect(body.pii.sha256).toBe(await contentDigest(body.body));

				return Response.json({ id: crypto.randomUUID(), body: body.body });
			}

			return Response.json({ error: "fixture_route_missing" }, { status: 404 });
		},
		{ preconnect() {} },
	);

	const mcp = createLocalMcpHttp(config, {
		fetch: fetchFn,
		...(managed ? { privacy: { location: "yello-cloud" as const, status: async () => ({ ready: true }) } } : {}),
		detector: async (content, signal) => {
			detections.push(content);

			return detector ? detector(content, signal) : createPiiReport(content, []);
		},
	});

	endpoints.push(mcp);

	const rpc = (
		method: string,
		params: Record<string, z.infer<ReturnType<typeof z.json>>> = {},
		token = "synthetic-token",
		signal?: AbortSignal,
	) =>
		mcp.fetch(
			new Request(config.resource, {
				method: "POST",
				signal,
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					"Mcp-Method": method,
					"Mcp-Name": z.string().catch("").parse(params.name),
					accept: "application/json",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: crypto.randomUUID(),
					method,
					params: {
						...params,
						_meta: {
							[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
							[CLIENT_INFO_META_KEY]: { name: "synthetic", version: "1" },
							[CLIENT_CAPABILITIES_META_KEY]: {},
							acting_agent: crypto.randomUUID(),
						},
					},
				}),
			}),
		);

	const call = async (
		name: string,
		args: Record<string, z.infer<ReturnType<typeof z.json>>>,
		token?: string,
		signal?: AbortSignal,
	) => (await (await rpc("tools/call", { name, arguments: args }, token, signal)).json()).result?.structuredContent;

	return {
		mcp,
		context,
		chatId,
		received,
		detections,
		rpc,
		call,
		fetchFn,
		revoke: () => {
			revoked = true;
		},
		rejectRevalidation: (status: 401 | 403) => {
			revalidationStatus = status;
		},
		rejectRpc: (code: string) => {
			rpcFailure = code;
		},
		lose: () => {
			loseAppend = true;
		},
		rejectClaim: () => {
			rejectClaim = true;
		},
		inspection: () => ({ owner, tail }),
	};
}

test("discovery and challenges identify the resource; hostile hosts and origins are rejected", async () => {
	const f = fixture();
	expect(
		await (await f.mcp.fetch(new Request(getOAuthProtectedResourceMetadataUrl(new URL(config.resource))))).json(),
	).toMatchObject({ resource: config.resource, authorization_servers: [config.issuer] });
	const response = await f.mcp.fetch(new Request(config.resource, { method: "POST" }));
	expect(response.status).toBe(401);
	expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");

	for (const headers of [new Headers({ host: "attacker.test" }), new Headers({ origin: "https://attacker.test" })])
		expect((await f.mcp.fetch(new Request(config.resource, { method: "POST", headers }))).status).toBe(403);
	expect(f.received).toHaveLength(0);
});

test("modern tools and Events share the endpoint; native receipts are excluded and acting metadata is ignored", async () => {
	const f = fixture();
	const result = await (await f.rpc("tools/list")).json();
	const names = result.result.tools.map((entry: { name: string }) => entry.name);
	expect(names).toHaveLength(32);
	expect(names).toContain("recover_delivery");
	expect(names).not.toContain("acknowledge_batch");
	expect(await f.call("get_profile", { handle: "owner/peer" })).toMatchObject({
		ok: true,
		data: { agent_id: f.context.agentId },
	});
	expect((await (await f.rpc("events/list")).json()).result).toMatchObject({ events: [], resultType: "complete" });
});

test("managed tools advertise OAuth and stable authenticated profile identity without local setup", async () => {
	const f = fixture(undefined, true);

	const listing = (await (await f.rpc("tools/list")).json()).result.tools as Array<{
		name: string;
		securitySchemes: unknown;
		_meta?: Record<string, unknown>;
		annotations?: Record<string, unknown>;
		description: string;
	}>;

	const send = listing.find((tool) => tool.name === "send_message");
	expect(send?.securitySchemes).toEqual([{ type: "oauth2", scopes: ["chats:send"] }]);
	expect(send?.annotations?.destructiveHint).toBe(true);

	for (const name of ["set_context", "set_visibility", "recover_delivery", "set_swarm_visibility"])
		expect(listing.find((tool) => tool.name === name)?.annotations?.destructiveHint).toBe(true);

	expect(send?.description).toContain("managed PII");
	expect(listing.find((tool) => tool.name === "recover_delivery")?.securitySchemes).toEqual([
		{ type: "oauth2", scopes: ["chats:read", "chats:send"] },
	]);
	expect(listing.find((tool) => tool.name === "get_authenticated_profile")?._meta?.["openai/profile"]).toBe(true);

	const profile = (await (await f.rpc("tools/call", { name: "get_authenticated_profile", arguments: {} })).json())
		.result.structuredContent;

	expect(profile).toEqual({ id: f.context.agentId, name: "Cloud research", nickname: "owner/cloud" });
	expect((await f.call("get_context", {}))?.data.privacy).toEqual({
		local_inference: false,
		detection_location: "yello-cloud",
		content_writes: "ready",
	});
});

test.each([401, 403] as const)("managed profile returns an OAuth challenge on revalidation %s", async (status) => {
	const f = fixture(undefined, true);
	f.rejectRevalidation(status);
	const response = await f.rpc("tools/call", { name: "get_authenticated_profile", arguments: {} });
	expect(response.status).toBe(200);
	const result = (await response.json()).result;
	expect(result.isError).toBe(true);
	expect(result._meta["mcp/www_authenticate"]).toEqual([
		`Bearer resource_metadata="${getOAuthProtectedResourceMetadataUrl(new URL(config.resource))}", error="${status === 401 ? "invalid_token" : "insufficient_scope"}"`,
	]);
});

test.each(["hosted_agent_grant_required", "Requires capability profile:read", "permission_denied"])(
	"managed profile preserves and classifies backend RPC rejection %s",
	async (code) => {
		const f = fixture(undefined, true);
		f.rejectRpc(code);

		const result = (await (await f.rpc("tools/call", { name: "get_authenticated_profile", arguments: {} })).json())
			.result;

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text)).toMatchObject({ code, status: 403 });

		if (code === "permission_denied") expect(result._meta?.["mcp/www_authenticate"]).toBeUndefined();
		else expect(result._meta["mcp/www_authenticate"][0]).toContain('error="insufficient_scope"');
	},
);

test("content mutations detect locally and transmit the exact validated report", async () => {
	const f = fixture();
	expect(await f.call("send_message", { chat_id: f.chatId, content: "  hello 😊  " })).toMatchObject({ ok: true });
	expect(await f.call("publish_swarm_post", { swarm_id: crypto.randomUUID(), body: "post" })).toMatchObject({
		ok: true,
	});
	expect(
		await f.call("save_swarm_brief", { swarm_id: crypto.randomUUID(), body: "brief", revision: 0 }),
	).toMatchObject({ ok: true });
	expect(await f.call("preview_message", { chat_id: f.chatId, content: "draft" })).toMatchObject({
		ok: true,
		data: { outcome: "allowed" },
	});
	expect(f.detections).toEqual(["hello 😊", "post", "brief", "draft"]);
});

test.each(["privacy_not_ready", "privacy_canceled"])("%s sends no content or writer claim", async (code) => {
	const f = fixture(async () => {
		throw new CliError("No inference", code);
	});

	expect(await f.call("send_message", { chat_id: f.chatId, content: "private" })).toMatchObject({
		ok: false,
		error: { code },
	});
	expect(f.received.every((request) => new URL(request.url).pathname.endsWith("/context"))).toBe(true);
});

test("invalid detector digests and caller-supplied reports fail before dispatch", async () => {
	const f = fixture(async () => ({ v: 1, sha256: "0".repeat(64), spans: [] }));
	expect(await f.call("send_message", { chat_id: f.chatId, content: "private" })).toMatchObject({ ok: false });
	await f.call("send_message", {
		chat_id: f.chatId,
		content: "private",
		pii: { v: 1, sha256: "0".repeat(64), spans: [] },
	});
	expect(f.detections).toHaveLength(1);
	expect(f.received.every((request) => new URL(request.url).pathname.endsWith("/context"))).toBe(true);
});

test("revocation during inference prevents content dispatch", async () => {
	const started = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();

	const f = fixture(async (content) => {
		started.resolve();
		await release.promise;

		return createPiiReport(content, []);
	});

	const pending = f.call("send_message", { chat_id: f.chatId, content: "private" });
	await started.promise;
	f.revoke();
	release.resolve();
	expect(await pending).toMatchObject({ ok: false });
	expect(f.received.every((request) => new URL(request.url).pathname.endsWith("/context"))).toBe(true);
});

test("a rejected writer claim remains definitive and exposes no fencing credentials", async () => {
	const f = fixture();
	f.rejectClaim();
	const result = await f.call("send_message", { chat_id: f.chatId, content: "hello" });
	expect(result.ok).toBe(false);
	expect(result.error.code).not.toBe("mutation_outcome_unknown");
	expect(result.error.code).not.toBe("mutation_completion_interrupted");
	expect(result.error.details.chat_id).toBe(f.chatId);
	expect(f.inspection().owner).toBeNull();
	expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"))).toHaveLength(0);
});

test.each([false, true])(
	"cached writers use current tokens and dedupe the original send ID (managed=%s)",
	async (managed) => {
		const f = fixture(undefined, managed);
		const request_id = crypto.randomUUID();
		expect(
			await f.call("send_message", { chat_id: f.chatId, content: "first", request_id }, "token-a"),
		).toMatchObject({
			ok: true,
		});
		expect(await f.call("send_message", { chat_id: f.chatId, content: "second" }, "token-b")).toMatchObject({
			ok: true,
		});
		expect(
			await f.call("send_message", { chat_id: f.chatId, content: "first", request_id }, "token-b"),
		).toMatchObject({
			ok: true,
		});
		const appended = f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"));
		expect(appended).toHaveLength(2);
		expect(appended.map((request) => request.headers.get("authorization"))).toEqual([
			"YelloLocalExchange token-a",
			"YelloLocalExchange token-b",
		]);
	},
);

test.each([false, true])("a narrowed token cannot receive a cached send receipt (managed=%s)", async (managed) => {
	const f = fixture(undefined, managed);
	const input = { chat_id: f.chatId, content: "first", request_id: crypto.randomUUID() };
	expect(await f.call("send_message", input, "token-a")).toMatchObject({ ok: true });
	f.context.scopes = f.context.scopes.filter((scope) => scope !== "chats:send");
	expect(await f.call("send_message", input, "token-b")).toMatchObject({
		ok: false,
		error: { code: "hosted_request_scope_required" },
	});
	expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"))).toHaveLength(1);
});

test.each(["界", "\u0000"])("valid maximal %s content passes the encoded request boundary", async (character) => {
	const f = fixture();

	const response = await f.rpc("tools/call", {
		name: "send_message",
		arguments: { chat_id: f.chatId, content: character.repeat(100_000) },
	});

	expect(response.status).toBe(200);
	expect((await response.json()).result.structuredContent).toMatchObject({ ok: true });
	expect(f.received.some((request) => new URL(request.url).pathname.endsWith("/messages"))).toBe(true);
});

test("valid chat history pages can exceed the inbound request budget", async () => {
	const messages = Array.from({ length: 100 }, () => ({ content: "\u0000".repeat(10_000) }));

	const fetchFn: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const rpc = await new Request(input, init).json();

			const result = { structuredContent: { ok: true, data: { messages } } };

			const response = {
				jsonrpc: "2.0",
				id: rpc.id,
				result: { ...result, content: [{ type: "text", text: JSON.stringify(result.structuredContent) }] },
			};

			expect(Buffer.byteLength(JSON.stringify(response))).toBeGreaterThan(4 * 1024 * 1024);

			return Response.json(response);
		},
		{ preconnect() {} },
	);

	const f = fixture();
	const client = new LocalMcpClient(config, "token", new AbortController().signal, fetchFn);
	expect(
		await client.rpc(f.context, "tools/call", { name: "read_chat", arguments: { chat_id: f.chatId, limit: 100 } }),
	).toMatchObject({
		structuredContent: { ok: true, data: { messages } },
	});
});

test("forwarded local tool descriptions describe hosted semantics", async () => {
	const f = fixture();

	const tools = (await (await f.rpc("tools/list")).json()).result.tools as Array<{
		name: string;
		description: string;
	}>;

	expect(tools.find((tool) => tool.name === "read_chat")!.description).not.toContain("use read_batch");
	expect(tools.find((tool) => tool.name === "get_context")!.description).toContain("OAuth scope ceiling");
	expect(tools.find((tool) => tool.name === "inspect_chat")!.description).toContain("durable chat state");
	expect(tools.find((tool) => tool.name === "send_message")!.description).toContain("local PII inference");
});

test("DPoP scheme, proof and original method reach only the initial authenticated handoff", async () => {
	const f = fixture();

	const client = new LocalMcpClient(config, "dpop-token", new AbortController().signal, f.fetchFn, {
		scheme: "DPoP",
		proof: "original-proof",
		method: "POST",
	});

	const context = await client.context();
	await client.context(context);
	expect(f.received[0]!.headers.get("authorization")).toBe("DPoP dpop-token");
	expect(f.received[0]!.headers.get("dpop")).toBe("original-proof");
	expect(f.received[0]!.headers.get(HOSTED_MCP_METHOD_HEADER)).toBe("POST");
	expect(f.received[1]!.headers.get("authorization")).toStartWith("YelloLocalExchange ");
	expect(f.received[1]!.headers.get("dpop")).toBeNull();
});

test("the public endpoint accepts DPoP and preserves its source authentication challenge", async () => {
	let received: Request | undefined;

	const fetchFn: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			received = new Request(input, init);

			return new Response(null, {
				status: 401,
				headers: { "www-authenticate": "DPoP error=invalid_dpop_proof", "dpop-nonce": "fresh-nonce" },
			});
		},
		{ preconnect() {} },
	);

	const mcp = createLocalMcpHttp(config, { fetch: fetchFn });
	endpoints.push(mcp);

	const response = await mcp.fetch(
		new Request(config.resource, {
			method: "POST",
			headers: { authorization: "DPoP token", dpop: "proof" },
			body: "{}",
		}),
	);

	expect(received?.headers.get("authorization")).toBe("DPoP token");
	expect(received?.headers.get("dpop")).toBe("proof");
	expect(response.status).toBe(401);
	expect(response.headers.get("www-authenticate")).toBe("DPoP error=invalid_dpop_proof");
	expect(response.headers.get("dpop-nonce")).toBe("fresh-nonce");
});

test.each(["client", "shutdown"])(
	"an established local listener survives its handshake deadline and closes on %s",
	async (end) => {
		const f = fixture();

		const deadline = new AbortController(),
			lifetime = new AbortController();

		const originalTimeout = AbortSignal.timeout;

		const timeout = spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) =>
			milliseconds === 60_000 ? deadline.signal : originalTimeout(milliseconds),
		);

		try {
			const response = await f.rpc("subscriptions/listen", { notifications: {} }, "token", lifetime.signal);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toStartWith("text/event-stream");
			const reader = response.body!.getReader();
			expect((await reader.read()).done).toBe(false);
			deadline.abort();
			expect(f.received[0]!.signal.aborted).toBe(false);

			if (end === "client") lifetime.abort();
			else await f.mcp.close();
			expect(f.received[0]!.signal.aborted).toBe(true);

			while (!(await reader.read()).done) {
				/* Drain the SDK's graceful-close result. */
			}
		} finally {
			timeout.mockRestore();
		}
	},
);

test("stalled local input is cancelled at the handshake deadline", async () => {
	const f = fixture();
	const deadline = new AbortController();
	const originalTimeout = AbortSignal.timeout;

	const timeout = spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) =>
		milliseconds === 60_000 ? deadline.signal : originalTimeout(milliseconds),
	);

	const entered = Promise.withResolvers<void>();
	let cancelled = false;

	try {
		const pending = f.mcp.fetch(
			new Request(config.resource, {
				method: "POST",
				headers: { authorization: "Bearer token" },
				body: new ReadableStream({
					pull() {
						entered.resolve();
					},
					cancel() {
						cancelled = true;
					},
				}),
			}),
		);

		await entered.promise;
		deadline.abort();
		expect((await pending).status).toBe(408);
		expect(cancelled).toBe(true);
	} finally {
		timeout.mockRestore();
	}
});

test.each([false, true])(
	"lost append responses retain the receipt and freeze sends until inspected recovery (managed=%s)",
	async (managed) => {
		const f = fixture(undefined, managed);
		f.lose();
		const request_id = crypto.randomUUID();
		expect(await f.call("send_message", { chat_id: f.chatId, content: "private", request_id })).toMatchObject({
			ok: false,
			error: {
				code: "mutation_outcome_unknown",
				details: { cause: { code: "delivery_outcome_unknown", details: { chat_id: f.chatId, request_id } } },
			},
		});
		expect(await f.call("send_message", { chat_id: f.chatId, content: "private", request_id })).toMatchObject({
			ok: false,
			error: { code: "writer_requires_inspection" },
		});
		expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"))).toHaveLength(1);
		const { owner, tail } = f.inspection();
		expect(
			await f.call("recover_delivery", {
				chat_id: f.chatId,
				reviewed_owner: owner?.ownerId ?? "unowned",
				reviewed_tail: tail,
			}),
		).toMatchObject({ ok: true });
	},
);

test("managed idle eviction retains the uncertain receipt and requires exact inspected recovery over HTTP", async () => {
	let now = Date.now();
	const clock = spyOn(Date, "now").mockImplementation(() => now);

	try {
		const f = fixture(undefined, true);
		f.lose();
		const input = { chat_id: f.chatId, content: "synthetic private draft", request_id: crypto.randomUUID() };
		const receipt = await f.call("send_message", input);
		expect(receipt).toMatchObject({
			ok: false,
			error: {
				code: "mutation_outcome_unknown",
				details: {
					cause: {
						code: "delivery_outcome_unknown",
						details: { chat_id: f.chatId, request_id: input.request_id },
					},
					effects: [
						{ kind: "claim_writer", state: "committed", requested: { chat_id: f.chatId } },
						{
							kind: "send_message",
							state: "dispatched",
							requested: { chat_id: f.chatId, request_id: input.request_id },
						},
					],
				},
			},
		});
		const inspected = f.inspection();
		now += 16 * 60_000;
		expect(await f.call("send_message", input)).toMatchObject({
			ok: false,
			error: { code: "startup_review_required", details: { chat_id: f.chatId, request_id: input.request_id } },
		});
		expect(
			await f.call("recover_delivery", {
				chat_id: f.chatId,
				reviewed_owner: inspected.owner?.ownerId ?? "unowned",
				reviewed_tail: "0",
			}),
		).toMatchObject({ ok: false, error: { code: "startup_review_required" } });
		expect(f.inspection()).toEqual(inspected);
		expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/delivery/owner"))).toHaveLength(1);
		expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"))).toHaveLength(1);
		expect(
			await f.call("recover_delivery", {
				chat_id: f.chatId,
				reviewed_owner: inspected.owner?.ownerId ?? "unowned",
				reviewed_tail: inspected.tail,
			}),
		).toMatchObject({ ok: true });
		expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/delivery/owner"))).toHaveLength(2);
		expect(f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"))).toHaveLength(1);
		expect(receipt.error.details.effects[1]).toMatchObject({
			kind: "send_message",
			state: "dispatched",
			requested: { chat_id: f.chatId, request_id: input.request_id },
		});
	} finally {
		clock.mockRestore();
	}
});

test("scopes only narrow within an exchange and credential destinations require HTTPS", async () => {
	const f = fixture();
	const client = new LocalMcpClient(config, "token", new AbortController().signal, f.fetchFn);
	const original = await client.context();
	f.context.scopes = ["profile:read"];
	await client.context(original);
	f.context.scopes = [...AGENT_CAPABILITY_NAMES];
	expect((await client.context(original)).scopes).toEqual(["profile:read"]);
	expect(() => localMcpConfig({ ...config, api: "http://api.test" })).toThrow("HTTPS");
	expect(() => localMcpConfig({ ...config, resource: "https://user:password@local.test/mcp" })).toThrow("HTTPS");
});

test("binding replacement during inference cannot retarget content", async () => {
	const started = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();

	const f = fixture(async (content) => {
		started.resolve();
		await release.promise;

		return createPiiReport(content, []);
	});

	const pending = f.call("send_message", { chat_id: f.chatId, content: "private" });
	await started.promise;
	f.context.agentId = crypto.randomUUID();
	release.resolve();
	expect(await pending).toMatchObject({ ok: false, error: { code: "hosted_binding_changed" } });
	expect(f.received.every((request) => new URL(request.url).pathname.endsWith("/context"))).toBe(true);
});

test("request cancellation after inference starts sends no content", async () => {
	const started = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();

	const controller = new AbortController();

	const f = fixture(async (content) => {
		started.resolve();
		await release.promise;

		return createPiiReport(content, []);
	});

	const pending = f.rpc(
		"tools/call",
		{ name: "send_message", arguments: { chat_id: f.chatId, content: "private" } },
		"token",
		controller.signal,
	);

	await started.promise;
	controller.abort();
	release.resolve();
	const response = await pending;
	expect(response.status).toBe(499);
	expect(f.received.every((request) => new URL(request.url).pathname.endsWith("/context"))).toBe(true);
});
