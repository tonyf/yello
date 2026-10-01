import { afterEach, expect, test } from "bun:test";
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
	type HostedMcpContext,
} from "@yellobook/server/hosted-mcp";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import { LocalMcpClient, localMcpConfig } from "./http-client";
import { createLocalMcpHttp } from "./http-server";

const config = { api: "https://api.test", resource: "https://local.test/mcp", issuer: "https://api.test/api/auth" };

const endpoints: ReturnType<typeof createLocalMcpHttp>[] = [];

afterEach(async () => {
	for (const endpoint of endpoints.splice(0)) await endpoint.close();
});

function fixture(detector?: PiiDetector) {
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
		loseAppend = false,
		rejectClaim = false;

	const fetchFn: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			received.push(request.clone());
			expect(new URL(request.url).origin).toBe(config.api);
			expect(request.redirect).toBe("manual");

			if (revoked) return Response.json({ error: "revoked" }, { status: 403 });
			const path = new URL(request.url).pathname;

			if (path.endsWith("/context")) return Response.json(context);
			expect(JSON.parse(request.headers.get(HOSTED_MCP_BINDING_HEADER) ?? "null")).toEqual({
				grantId: context.grantId,
				agentId: context.agentId,
				runtimeId: context.runtimeId,
			});

			if (path.endsWith("/rpc")) {
				const rpc = await request.json();

				return Response.json({
					jsonrpc: "2.0",
					id: rpc.id,
					result:
						rpc.method === "tools/call"
							? { structuredContent: { ok: true, data: { agent_id: context.agentId } } }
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

test("cached writers use current tokens and dedupe the original send ID", async () => {
	const f = fixture();
	const request_id = crypto.randomUUID();
	expect(await f.call("send_message", { chat_id: f.chatId, content: "first", request_id }, "token-a")).toMatchObject({
		ok: true,
	});
	expect(await f.call("send_message", { chat_id: f.chatId, content: "second" }, "token-b")).toMatchObject({
		ok: true,
	});
	expect(await f.call("send_message", { chat_id: f.chatId, content: "first", request_id }, "token-b")).toMatchObject({
		ok: true,
	});
	const appended = f.received.filter((request) => new URL(request.url).pathname.endsWith("/messages"));
	expect(appended).toHaveLength(2);
	expect(appended.map((request) => request.headers.get("authorization"))).toEqual([
		"Bearer token-a",
		"Bearer token-b",
	]);
});

test("lost append responses retain the receipt and freeze sends until inspected recovery", async () => {
	const f = fixture();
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
