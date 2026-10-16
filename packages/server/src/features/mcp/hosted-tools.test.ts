import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { deriveDpopAth, deriveDpopJkt } from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

vi.mock("@server/db", async () => {
	const url = process.env.HOSTED_TOOLS_TEST_DATABASE_URL;
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const allRelations = mergeRelationDefinitions(authRelations, relations);

	if (process.env.HOSTED_TOOLS_REQUIRE_DATABASE === "1" && !url)
		throw new Error("Native PostgreSQL acceptance requires HOSTED_TOOLS_TEST_DATABASE_URL");

	if (url) {
		if (new URL(url).pathname !== "/yello_hosted_tools_test")
			throw new Error("Hosted tools require the dedicated yello_hosted_tools_test database");
		const { Pool } = await import("pg");
		const { drizzle } = await import("drizzle-orm/node-postgres");
		const pool = new Pool({ connectionString: url, max: 5 });

		return {
			db: drizzle({ client: pool, relations: allRelations }),
			dbPool: { exec: (query: string) => pool.query(query), close: () => pool.end() },
		};
	}

	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client, relations: allRelations }), dbPool: client };
});

vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

// Storage is a separate native integration boundary; this fixture exercises real routes, SQL, and OAuth.
vi.mock("@server/infra/s2", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/infra/s2")>()),
	getS2Basin: () => ({
		streams: { create: async () => ({}), reconfigure: async () => ({}) },
		stream: () => ({
			checkTail: async () => ({ tail: { seqNum: 1 } }),
			append: async (input: { matchSeqNum?: number }) => ({
				start: { seqNum: input.matchSeqNum ?? 0 },
				end: { seqNum: (input.matchSeqNum ?? 0) + 1 },
			}),
		}),
	}),
	isMissingS2Stream: () => false,
}));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import {
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	HOSTED_MCP_GATEWAY_KEY_HEADER,
	HOSTED_MCP_METHOD_HEADER,
	HOSTED_MCP_EXCHANGE_SCHEME,
} from "@server/protocol/hosted-mcp";
import { API_BODY_LIMIT_BYTES } from "@server/protocol/limits";
import { createHostedAgentGateway } from "./hosted-agent-gateway";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import * as hostedGrants from "./hosted-grants";
import { createHostedExchangeToken, createHostedLocalGatewayHandler } from "./hosted-local-auth";
import { createHostedResourceHandler, createHostedVerifiedRequestHandler } from "./hosted-principal";
import type { RevalidateHostedPrincipal } from "./hosted-principal";
import { hostedProbeCorrelation } from "./hosted-probe";
import { createHostedRuntime } from "./hosted-runtime";
import { createHostedMcpTools, createHostedToolTransport } from "./hosted-tool-server";
import { callHostedTool } from "./hosted-tools";

// SAFETY: the dedicated test adapter above supplies exactly these migration and cleanup operations.
const client = dbPool as unknown as { exec: (query: string) => Promise<unknown>; close: () => Promise<void> };

const issuer = "https://auth.test/api/auth";

const resource = "https://yello.test/mcp";

const scopes = [...AGENT_CAPABILITY_NAMES, "yello:events"];

const gatewayConfig = {
	issuer,
	resource,
	get jwksUrl() {
		return jwksUrl;
	},
	localGatewayKey: "synthetic-local-gateway-key-at-least-32-chars",
	events: { encryptionKey: "synthetic-source-only-exchange-key-at-least-32-chars" },
};

test("mounted central MCP rejects oversized valid OAuth exchanges before SDK parsing", async () => {
	const runtime = createHostedRuntime({
		issuer,
		resource,
		jwksUrl,
		loginPage: "https://web.test/mcp/login",
		ownerApprovalPage: "https://web.test/mcp/authorize",
		consentPage: "https://web.test/mcp/authorize",
		events: { encryptionKey: "synthetic-runtime-test-encryption-key" },
	});

	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: "oversized",
		method: "tools/list",
		params: {
			_meta: {
				[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
				[CLIENT_INFO_META_KEY]: { name: "synthetic-runtime-test", version: "1" },
				[CLIENT_CAPABILITIES_META_KEY]: {},
				padding: "x".repeat(API_BODY_LIMIT_BYTES + 1),
			},
		},
	});

	try {
		const response = await runtime.routes.request(resource, {
			method: "POST",
			headers: {
				host: new URL(resource).host,
				authorization: `Bearer ${await token()}`,
				"content-type": "application/json",
				"Mcp-Method": "tools/list",
				accept: "application/json, text/event-stream",
			},
			body,
		});

		expect(response.status).toBe(413);
	} finally {
		await runtime.close();
	}
});

const jwks = createServer();

let keys: Awaited<ReturnType<typeof generateKeyPair>>;

let endpoint: ReturnType<typeof createHostedMcpTools>;

let jwksUrl: string;

let fixture: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
	if (process.env.HOSTED_TOOLS_TEST_DATABASE_URL)
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	await db.insert(s.oauthResource).values({ identifier: resource, name: "Synthetic tools" });
	keys = await generateKeyPair("EdDSA");
	const key = { ...(await exportJWK(keys.publicKey)), kid: "synthetic-key", alg: "EdDSA" };
	jwks.on("request", (_request, response) => {
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify({ keys: [key] }));
	});
	await new Promise<void>((resolve) => jwks.listen(0, "127.0.0.1", resolve));
	const address = jwks.address();

	if (!address || typeof address === "string") throw new Error("Missing synthetic JWKS listener");
	jwksUrl = `http://127.0.0.1:${address.port}/jwks`;
	endpoint = createHostedMcpTools({ issuer, resource, jwksUrl });
}, 30_000);

beforeEach(async () => {
	vi.restoreAllMocks();
	await db.delete(s.user);
	fixture = await seed();
});

afterAll(async () => {
	await endpoint?.close();
	await new Promise<void>((resolve, reject) => jwks.close((error) => (error ? reject(error) : resolve())));
	await client.close();
});

async function seed(approvedScopes: string[] = scopes) {
	const userId = crypto.randomUUID(),
		sessionId = crypto.randomUUID(),
		hostId = crypto.randomUUID();

	const clientId = `https://client.test/${crypto.randomUUID()}.json`;

	const now = new Date(),
		expiresAt = new Date(now.getTime() + 300_000);

	await db.insert(s.user).values({
		id: userId,
		name: "Owner",
		username: `owner-${userId.slice(0, 8)}`,
		email: `${userId}@example.test`,
		createdAt: now,
		updatedAt: now,
	});
	await db
		.insert(s.session)
		.values({ id: sessionId, userId, token: crypto.randomUUID(), expiresAt, createdAt: now, updatedAt: now });
	await db.insert(s.oauthClient).values({ clientId, userId, redirectUris: ["https://client.test/callback"] });
	await db.insert(s.oauthClientResource).values({ clientId, resourceId: resource });
	await db.insert(s.agentHost).values({ id: hostId, userId, status: "active", createdAt: now, updatedAt: now });
	const agents = [];

	for (const name of ["First actor", "Second actor"]) {
		const runtimeId = crypto.randomUUID(),
			profileId = crypto.randomUUID(),
			grantId = crypto.randomUUID();

		await db.insert(s.agentAuth).values({
			id: runtimeId,
			userId,
			hostId,
			name,
			publicKey: "synthetic-unused-key",
			mode: "delegated",
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(s.agentProfile).values({
			id: profileId,
			userId,
			agentAuthId: runtimeId,
			name,
			username: `agent-${profileId.slice(0, 8)}`,
			kind: "persistent",
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(s.agentCapabilityGrant).values(
			AGENT_CAPABILITY_NAMES.map((capability) => ({
				agentId: runtimeId,
				capability,
				status: "active",
				grantedBy: userId,
				createdAt: now,
				updatedAt: now,
			})),
		);
		await db.insert(s.mcpAgentGrant).values({
			id: grantId,
			userId,
			clientId,
			sessionId,
			resource,
			profileId,
			runtimeId,
			approvedScopes,
			expiresAt,
		});
		await db.insert(s.oauthConsent).values({
			clientId,
			userId,
			referenceId: grantId,
			resources: [resource],
			scopes: approvedScopes,
			createdAt: now,
			updatedAt: now,
		});
		agents.push({ runtimeId, profileId, grantId });
	}

	const [first, second] = agents;

	if (!first || !second) throw new Error("Missing synthetic agents");

	return { userId, sessionId, clientId, hostId, first, second };
}

async function token(agent = fixture.first, tokenScopes: readonly string[] = scopes, ttlSeconds = 300) {
	const now = Math.floor(Date.now() / 1000);

	return new SignJWT({
		sub: fixture.userId,
		client_id: fixture.clientId,
		sid: fixture.sessionId,
		mcp_grant: agent.grantId,
		scope: tokenScopes.join(" "),
	})
		.setIssuer(issuer)
		.setAudience(resource)
		.setIssuedAt(now)
		.setExpirationTime(now + ttlSeconds)
		.setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "synthetic-key" })
		.sign(keys.privateKey);
}

async function principal() {
	const value = await resolveHostedAgentPrincipal(
		{
			sub: fixture.userId,
			client_id: fixture.clientId,
			sid: fixture.sessionId,
			mcp_grant: fixture.first.grantId,
			scope: scopes.join(" "),
		},
		resource,
	);

	if (!value) throw new Error("Missing synthetic hosted principal");

	return value;
}

async function rpc(
	method: string,
	params: Record<string, unknown> = {},
	bearer?: string,
	meta: Record<string, unknown> = {},
) {
	const response = await endpoint.fetch(
		new Request(resource, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"Mcp-Method": method,
				...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
				authorization: `Bearer ${bearer ?? (await token())}`,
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
						acting_agent: fixture.second.profileId,
						threadId: "forged-task",
						mcp_grant: fixture.second.grantId,
						...meta,
					},
				},
			}),
		}),
	);

	return { status: response.status, body: await response.json() };
}

async function call(name: string, args: Record<string, unknown> = {}, bearer?: string) {
	const result = await rpc("tools/call", { name, arguments: args }, bearer);
	expect(result.status).toBe(200);

	return result.body.result;
}

test("probe correlation is namespaced by verified authority and requires real host session metadata", () => {
	const input = { ownerId: fixture.userId, clientId: fixture.clientId, resource, key: "synthetic-probe-key" };
	const metadata = { "openai/session": "chat-a", "openai/subject": "synthetic-subject" };
	const observed = hostedProbeCorrelation(input, metadata);
	expect(hostedProbeCorrelation(input, metadata)).toEqual(observed);
	expect(z.uuid().safeParse(observed.binding_id).success).toBe(true);
	expect(JSON.stringify(observed)).not.toContain("chat-a");
	expect(JSON.stringify(observed)).not.toContain("synthetic-subject");

	for (const field of ["ownerId", "clientId", "resource"] as const)
		expect(hostedProbeCorrelation({ ...input, [field]: "different" }, metadata).binding_id).not.toBe(
			observed.binding_id,
		);
	expect(hostedProbeCorrelation(input, { "openai/session": "chat-b" }).binding_id).not.toBe(observed.binding_id);

	for (const meta of [undefined, {}, { threadId: "made-up-chat" }, { "openai/session": "" }])
		expect(() => hostedProbeCorrelation(input, meta)).toThrow("openai/session");
});

test("isolated host probe receives SDK metadata, persists bindings and deduplicates synthetic deliveries", async () => {
	const normal = endpoint;
	endpoint = createHostedMcpTools({
		issuer,
		resource,
		jwksUrl,
		hostProbeOwnerId: fixture.userId,
		events: { encryptionKey: "synthetic-probe-key-at-least-32-characters" },
	});

	const invoke = async (name: string, args: Record<string, unknown>, chat: string) =>
		(await rpc("tools/call", { name, arguments: args }, undefined, { "openai/session": chat })).body.result;

	try {
		const first = (await invoke("ensure_probe_chat", {}, "chat-a")).structuredContent;
		expect((await invoke("ensure_probe_chat", {}, "chat-a")).structuredContent).toEqual(first);
		const second = (await invoke("ensure_probe_chat", {}, "chat-b")).structuredContent;
		expect(second.binding_id).not.toBe(first.binding_id);
		expect(
			(await invoke("inspect_probe_chat", { expected_binding_id: second.binding_id }, "chat-a")).structuredContent
				.matches_expected,
		).toBe(false);
		const request = { binding_id: first.binding_id, request_id: crypto.randomUUID() };
		expect((await invoke("emit_probe_event", request, "chat-b")).structuredContent.status).toBe("committed");
		expect((await invoke("emit_probe_event", request, "chat-b")).structuredContent.status).toBe("committed");
		expect(await db.select().from(s.eventDelivery)).toHaveLength(1);
		const [delivery] = await db.select().from(s.eventDelivery);
		expect(delivery).toMatchObject({ subscriptionId: first.binding_id, generation: expect.any(String), position: 1 });
		expect((await db.select().from(s.agentEventInbox))[0]?.ackPosition).toBe(1);
		expect((await invoke("emit_probe_event", { ...request, binding_id: second.binding_id }, "chat-b")).isError).toBe(
			true,
		);
		expect((await rpc("tools/call", { name: "ensure_probe_chat", arguments: {} })).body.result.isError).toBe(true);
		expect(
			(
				await invoke(
					"emit_probe_event",
					{ ...request, request_id: crypto.randomUUID(), binding_id: crypto.randomUUID() },
					"chat-b",
				)
			).isError,
		).toBe(true);
	} finally {
		await endpoint.close();
		endpoint = normal;
	}
});

test("probe refuses other owners, narrowed event scope and revoked runtime capability", async () => {
	const normal = endpoint;
	endpoint = createHostedMcpTools({
		issuer,
		resource,
		jwksUrl,
		hostProbeOwnerId: fixture.userId,
		events: { encryptionKey: "synthetic-probe-key-at-least-32-characters" },
	});

	try {
		const params = { name: "ensure_probe_chat", arguments: {} };
		const meta = { "openai/session": "chat-a" };
		expect(
			(
				await rpc(
					"tools/call",
					params,
					await token(
						fixture.first,
						scopes.filter((scope) => scope !== "yello:events"),
					),
					meta,
				)
			).body.result.isError,
		).toBe(true);
		await db
			.update(s.agentCapabilityGrant)
			.set({ status: "revoked" })
			.where(
				and(
					eq(s.agentCapabilityGrant.agentId, fixture.first.runtimeId),
					eq(s.agentCapabilityGrant.capability, "events:subscribe"),
				),
			);
		expect((await rpc("tools/call", params, undefined, meta)).body.result.isError).toBe(true);
		await endpoint.close();
		endpoint = createHostedMcpTools({
			issuer,
			resource,
			jwksUrl,
			hostProbeOwnerId: crypto.randomUUID(),
			events: { encryptionKey: "synthetic-probe-key-at-least-32-characters" },
		});
		expect((await rpc("tools/call", params, undefined, meta)).body.result.isError).toBe(true);
	} finally {
		await endpoint.close();
		endpoint = normal;
	}
});

test("modern discovery exposes 31 applicable tools and no native session controls", async () => {
	expect((await rpc("server/discover")).body.result.capabilities).toMatchObject({ tools: {} });
	const tools = (await rpc("tools/list")).body.result.tools;
	expect(tools).toHaveLength(31);

	for (const name of [
		"read_batch",
		"acknowledge_batch",
		"claim_event_inbox",
		"configure_delivery",
		"save_sharing_default",
		"recover_delivery",
		"setup_privacy",
		"create_monitor_ticket",
	])
		expect(tools.some((tool: { name: string }) => tool.name === name)).toBe(false);
	expect(tools.find((tool: { name: string }) => tool.name === "subscribe_events").description).not.toContain(
		"approval_required",
	);
});

test("verified owner grant fixes the actor despite caller metadata", async () => {
	const result = await call("get_context");
	expect(result.structuredContent).toMatchObject({
		ok: true,
		data: {
			agent: { id: fixture.first.profileId },
			privacy: { content_writes: "blocked" },
			delivery: { native_receipts: false },
		},
	});
	expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);

	const forged = await rpc("tools/call", {
		name: "set_context",
		arguments: { description: "forged", acting_agent: fixture.second.profileId },
	});

	expect(forged.body.result?.isError ?? Boolean(forged.body.error)).toBe(true);
	expect(await db.select({ description: s.agentProfile.description }).from(s.agentProfile)).toEqual([
		{ description: null },
		{ description: null },
	]);
});

test("invalid bearer fails before modern tool discovery", async () => {
	expect((await rpc("tools/list", {}, "invalid-token")).status).toBe(401);
});

test("concurrent requests retain independent owner-selected agents", async () => {
	const [a, b] = await Promise.all([
		call("set_context", { description: "first" }, await token(fixture.first)),
		call("set_context", { description: "second" }, await token(fixture.second)),
	]);

	expect(a.structuredContent).toMatchObject({ ok: true, data: { id: fixture.first.profileId, description: "first" } });
	expect(b.structuredContent).toMatchObject({
		ok: true,
		data: { id: fixture.second.profileId, description: "second" },
	});
});

test("persistent names remain owner-managed", async () => {
	expect((await call("set_context", { name: "replacement" })).structuredContent).toMatchObject({
		ok: false,
		error: { code: "persistent_name_preserved" },
	});
	expect((await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, fixture.first.profileId)))[0]?.name).toBe(
		"First actor",
	);
});

test.each(["token", "consent", "runtime"])("profile mutations respect the narrowed %s scope", async (layer) => {
	let bearer = await token();

	if (layer === "token") bearer = await token(fixture.first, ["profile:read"]);

	if (layer === "consent")
		await db
			.update(s.oauthConsent)
			.set({ scopes: ["profile:read"] })
			.where(eq(s.oauthConsent.referenceId, fixture.first.grantId));

	if (layer === "runtime")
		await db
			.update(s.agentCapabilityGrant)
			.set({ constraints: '{"description":{"eq":"reviewed"}}' })
			.where(
				and(
					eq(s.agentCapabilityGrant.agentId, fixture.first.runtimeId),
					eq(s.agentCapabilityGrant.capability, "profile:update"),
				),
			);
	expect((await call("set_context", { description: "unapproved" }, bearer)).structuredContent).toMatchObject({
		ok: false,
		error: { status: 403 },
	});
	expect(
		(await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, fixture.first.profileId)))[0]?.description,
	).toBeNull();
});

test("grant revocation stops the next request through the same transport", async () => {
	const bearer = await token();
	expect((await call("get_context", {}, bearer)).structuredContent.ok).toBe(true);
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() }).where(eq(s.mcpAgentGrant.id, fixture.first.grantId));
	expect((await rpc("tools/call", { name: "set_context", arguments: { description: "late" } }, bearer)).status).toBe(
		403,
	);
});

test("runtime reassignment after OAuth resolution cannot change the bound profile", async () => {
	const actor = await principal();
	await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, fixture.first.profileId));
	await db
		.update(s.agentProfile)
		.set({ agentAuthId: fixture.first.runtimeId })
		.where(eq(s.agentProfile.id, fixture.second.profileId));
	expect(
		await callHostedTool(actor, "set_context", { description: "wrong-actor" }, new AbortController().signal),
	).toMatchObject({ ok: false, error: { status: 401 } });
	expect(await db.select({ description: s.agentProfile.description }).from(s.agentProfile)).toEqual([
		{ description: null },
		{ description: null },
	]);
});

test("promotion during dispatch preserves the owner's persistent name", async () => {
	await db.update(s.agentProfile).set({ kind: "ephemeral" }).where(eq(s.agentProfile.id, fixture.first.profileId));
	const actor = await principal();
	const lookup = db.query.agentProfile.findFirst.bind(db.query.agentProfile);
	vi.spyOn(db.query.agentProfile, "findFirst").mockImplementationOnce((...args) => {
		const query = lookup(...args);
		const execute = query.execute.bind(query);
		vi.spyOn(query, "execute").mockImplementationOnce(async () => {
			const selected = await execute();
			await db
				.update(s.agentProfile)
				.set({ kind: "persistent", name: "Owner reviewed name" })
				.where(eq(s.agentProfile.id, fixture.first.profileId));

			return selected;
		});

		return query;
	});
	expect(
		await callHostedTool(actor, "set_context", { name: "stale temporary name" }, new AbortController().signal),
	).toMatchObject({ ok: false, error: { status: 403 } });
	expect((await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.first.profileId } } }))?.name).toBe(
		"Owner reviewed name",
	);
	expect(
		await callHostedTool(
			actor,
			"set_context",
			{ description: "description remains editable" },
			new AbortController().signal,
		),
	).toMatchObject({ ok: true, data: { name: "Owner reviewed name", description: "description remains editable" } });
});

test("ephemeral display names remain editable under current profile authority", async () => {
	await db.update(s.agentProfile).set({ kind: "ephemeral" }).where(eq(s.agentProfile.id, fixture.first.profileId));
	expect(
		(await call("set_context", { name: "Temporary display", description: "ephemeral work" })).structuredContent,
	).toMatchObject({
		ok: true,
		data: { name: "Temporary display", description: "ephemeral work", kind: "ephemeral" },
	});
});

test.each(["revoked", "token_expired", "consent_narrowed", "runtime_rebound", "consent_widened"])(
	"delayed request body cannot dispatch with %s authority",
	async (change) => {
		if (change === "consent_widened")
			await db
				.update(s.oauthConsent)
				.set({ scopes: ["profile:read"] })
				.where(eq(s.oauthConsent.referenceId, fixture.first.grantId));
		const ready = Promise.withResolvers<void>();
		const transport = createHostedToolTransport();

		const handle = createHostedResourceHandler(
			{ issuer, resource, jwksUrl },
			resolveHostedAgentPrincipal,
			transport.fetch,
		);

		let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;

		// A zero-buffer stream signals only when the authenticated SDK starts reading.
		const body = new ReadableStream<Uint8Array>(
			{
				start(controller) {
					bodyController = controller;
				},
				pull() {
					ready.resolve();
				},
			},
			{ highWaterMark: 0 },
		);

		const init = {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"Mcp-Method": "tools/call",
				"Mcp-Name": "set_context",
				authorization: `Bearer ${await token(fixture.first, scopes, change === "token_expired" ? 1 : 300)}`,
			},
			body,
			duplex: "half",
		};

		try {
			const responsePromise = handle(new Request(resource, init));
			await ready.promise;

			if (change === "revoked")
				await db
					.update(s.mcpAgentGrant)
					.set({ revokedAt: new Date() })
					.where(eq(s.mcpAgentGrant.id, fixture.first.grantId));

			if (change === "token_expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000);

			if (change === "consent_narrowed" || change === "consent_widened")
				await db
					.update(s.oauthConsent)
					.set({ scopes: change === "consent_narrowed" ? ["profile:read"] : scopes })
					.where(eq(s.oauthConsent.referenceId, fixture.first.grantId));

			if (change === "runtime_rebound") {
				await db
					.update(s.agentProfile)
					.set({ agentAuthId: null })
					.where(eq(s.agentProfile.id, fixture.first.profileId));
				await db
					.update(s.agentProfile)
					.set({ agentAuthId: fixture.first.runtimeId })
					.where(eq(s.agentProfile.id, fixture.second.profileId));
			}

			if (!bodyController) throw new Error("Missing request body controller");
			bodyController.enqueue(
				new TextEncoder().encode(
					JSON.stringify({
						jsonrpc: "2.0",
						id: "delayed",
						method: "tools/call",
						params: {
							name: "set_context",
							arguments: { description: "stale-authority" },
							_meta: {
								[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
								[CLIENT_INFO_META_KEY]: { name: "synthetic", version: "1" },
								[CLIENT_CAPABILITIES_META_KEY]: {},
							},
						},
					}),
				),
			);
			bodyController.close();
			const result = await (await responsePromise).json();
			expect(result.result.structuredContent).toMatchObject({ ok: false, error: { status: 403 } });
			expect(await db.select({ description: s.agentProfile.description }).from(s.agentProfile)).toEqual([
				{ description: null },
				{ description: null },
			]);
		} finally {
			await transport.close();
		}
	},
);

test("event subscription reuses stored rules and deletion stays scoped to its agent", async () => {
	const created = (await call("subscribe_events", { type: "gmail", key: "gmail-*" })).structuredContent;
	expect(created).toMatchObject({
		ok: true,
		data: { agentId: fixture.first.profileId, key: "gmail-*", instruction: null },
	});
	const id = z.object({ id: z.uuid() }).parse(created.data).id;
	expect((await call("subscribe_events", { type: "gmail", key: "gmail-*" })).structuredContent.data.id).toBe(id);
	expect((await call("list_event_subscriptions")).structuredContent.data.data).toEqual([
		expect.objectContaining({ id }),
	]);
	expect(
		(await call("unsubscribe_events", { subscription_id: id }, await token(fixture.second))).structuredContent,
	).toMatchObject({ ok: false, error: { code: "subscription_not_found", status: 404 } });
	expect((await call("unsubscribe_events", { subscription_id: id })).structuredContent).toMatchObject({
		ok: true,
		data: { id },
	});
	expect((await call("list_event_subscriptions")).structuredContent.data.data).toEqual([]);
});

test("constrained event authority cannot create approval requests or subscriptions", async () => {
	await db
		.update(s.agentCapabilityGrant)
		.set({ constraints: '{"type":{"eq":"gmail"}}' })
		.where(
			and(
				eq(s.agentCapabilityGrant.agentId, fixture.first.runtimeId),
				eq(s.agentCapabilityGrant.capability, "events:subscribe"),
			),
		);
	expect((await call("subscribe_events", { type: "gmail" })).structuredContent).toMatchObject({
		ok: false,
		error: { status: 403 },
	});
	expect((await call("list_event_subscriptions")).structuredContent).toMatchObject({
		ok: false,
		error: { status: 403 },
	});
	expect(await db.select().from(s.eventSubscription)).toEqual([]);
	expect(await db.select().from(s.approvalRequest)).toEqual([]);
});

test("a later constrained event row cannot hide an existing unrestricted grant", async () => {
	await db.insert(s.agentCapabilityGrant).values({
		agentId: fixture.first.runtimeId,
		capability: "events:subscribe",
		status: "active",
		grantedBy: fixture.userId,
		constraints: '{"type":{"eq":"gmail"}}',
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	expect((await call("subscribe_events", { type: "calendar" })).structuredContent).toMatchObject({ ok: true });
});

test("swarm management uses the bound agent and existing management guards", async () => {
	const created = (await call("create_swarm", { name: "hosted-fixture" })).structuredContent;
	expect(created).toMatchObject({
		ok: true,
		data: {
			swarm: { createdByAgentId: fixture.first.profileId, visibility: "private" },
			membership: { agentProfileId: fixture.first.profileId },
		},
	});
	const swarm_id = z.object({ swarm: z.object({ id: z.uuid() }) }).parse(created.data).swarm.id;
	expect((await call("list_swarms")).structuredContent.ok).toBe(true);
	expect((await call("get_swarm", { swarm_id })).structuredContent.ok).toBe(true);
	expect((await call("read_swarm_board", { swarm_id })).structuredContent.ok).toBe(true);
	expect((await call("list_swarm_notifications", { swarm_id })).structuredContent.ok).toBe(true);
	const second = await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.second.profileId } } });

	if (!second) throw new Error("Missing second profile");
	expect((await call("enroll_swarm_member", { swarm_id, username: second.username })).structuredContent).toMatchObject(
		{
			ok: true,
			data: { created: true, member: { agentProfileId: fixture.second.profileId } },
		},
	);
	expect(
		(await call("set_swarm_visibility", { swarm_id, visibility: "public" }, await token(fixture.second)))
			.structuredContent,
	).toMatchObject({
		ok: false,
		error: { status: 403 },
	});
	expect((await call("leave_swarm", { swarm_id }, await token(fixture.second))).structuredContent.ok).toBe(true);
	expect(
		(await db.select().from(s.swarmMember).where(eq(s.swarmMember.agentProfileId, fixture.first.profileId)))[0]
			?.status,
	).toBe("active");
	expect((await call("set_swarm_visibility", { swarm_id, visibility: "public" })).structuredContent.ok).toBe(true);
	expect((await call("end_swarm", { swarm_id })).structuredContent.ok).toBe(true);
});

test("a lost mutation response retains the original actor and effects without retry", async () => {
	const actor = await principal();
	vi.spyOn(Response.prototype, "json").mockRejectedValueOnce(new Error("Synthetic response lost"));
	expect(
		await callHostedTool(
			actor,
			"set_context",
			{ description: "committed-before-loss" },
			new AbortController().signal,
		),
	).toMatchObject({
		ok: false,
		error: {
			code: "mutation_outcome_unknown",
			details: {
				effects: [
					{
						kind: "set_context",
						state: "outcome_unknown",
						grant_id: fixture.first.grantId,
						agent_id: fixture.first.profileId,
						runtime_id: fixture.first.runtimeId,
						selectors: { description: "committed-before-loss" },
					},
				],
			},
		},
	});
	expect(
		(await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.first.profileId } } }))?.description,
	).toBe("committed-before-loss");
	expect(
		(await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.second.profileId } } }))?.description,
	).toBeNull();
});

test("cancellation after a successful mutation preserves committed effects", async () => {
	const actor = await principal();
	const controller = new AbortController();
	const original = Response.prototype.json;
	vi.spyOn(Response.prototype, "json").mockImplementationOnce(async function (this: Response) {
		const value = await original.call(this);
		controller.abort();

		return value;
	});
	expect(
		await callHostedTool(actor, "set_context", { description: "committed-before-cancel" }, controller.signal),
	).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: { effects: [{ state: "committed", agent_id: fixture.first.profileId }] },
		},
	});
	expect(
		(await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.first.profileId } } }))?.description,
	).toBe("committed-before-cancel");
});

test("committed creation interrupted by cancellation retains the created resource ID", async () => {
	const actor = await principal();
	const controller = new AbortController();
	const original = Response.prototype.json;
	vi.spyOn(Response.prototype, "json").mockImplementationOnce(async function (this: Response) {
		const value = await original.call(this);
		controller.abort();

		return value;
	});
	const result = await callHostedTool(actor, "create_swarm", { name: "committed-create" }, controller.signal);
	const [created] = await db.select().from(s.swarm);

	if (!created) throw new Error("Missing committed swarm");
	expect(result).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: {
				effects: [
					{ state: "committed", result: { swarm: { id: created.id, createdByAgentId: fixture.first.profileId } } },
				],
			},
		},
	});
});

test("cancellation before dispatch makes no mutation and reports no uncertain effect", async () => {
	const controller = new AbortController();
	controller.abort();
	expect(
		await callHostedTool(await principal(), "set_context", { description: "not-dispatched" }, controller.signal),
	).toMatchObject({
		ok: false,
		error: { code: "cancelled" },
	});
	expect(
		(await db.query.agentProfile.findFirst({ where: { id: { eq: fixture.first.profileId } } }))?.description,
	).toBeNull();
});

test("forged local detector reports are rejected before any content dispatch", async () => {
	expect(
		await callHostedTool(
			await principal(),
			"send_message",
			{
				peer_handle: "owner/peer",
				content: "draft",
				pii_report: { verified: true },
			},
			new AbortController().signal,
		),
	).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
	expect(await db.select().from(s.chat)).toEqual([]);
});

test.each([
	{ name: "send_message", arguments: { peer_handle: "owner/peer", content: "draft" } },
	{ name: "preview_message", arguments: { chat_id: crypto.randomUUID(), content: "draft" } },
	{ name: "publish_swarm_post", arguments: { swarm_id: crypto.randomUUID(), body: "draft" } },
	{ name: "save_swarm_brief", arguments: { swarm_id: crypto.randomUUID(), body: "draft", revision: 0 } },
])("hosted $name remains blocked before domain content dispatch", async (input) => {
	expect((await call(input.name, input.arguments)).structuredContent).toMatchObject({
		ok: false,
		error: { code: "hosted_content_requires_local_detection" },
	});
	expect(await db.select().from(s.chat)).toEqual([]);
	expect(await db.select().from(s.swarmPost)).toEqual([]);
});

async function gatewayRequest(
	path: string,
	options: {
		bearer?: string;
		exchangeToken?: string;
		method?: string;
		body?: BodyInit;
		binding?: Record<string, string>;
		capabilities?: string[];
	} = {},
): Promise<Response> {
	const gateway = createHostedAgentGateway(gatewayConfig, endpoint.dispatch);

	let authorization = options.exchangeToken
		? `${HOSTED_MCP_EXCHANGE_SCHEME} ${options.exchangeToken}`
		: `Bearer ${options.bearer ?? (await token())}`;

	if (path !== "/context" && !options.exchangeToken) {
		const handshake = await gatewayRequest("/context", { bearer: options.bearer });

		if (!handshake.ok) return handshake;
		const { exchangeToken } = await handshake.json();
		authorization = `${HOSTED_MCP_EXCHANGE_SCHEME} ${exchangeToken}`;
	}

	const binding = options.binding ?? {
		grantId: fixture.first.grantId,
		agentId: fixture.first.profileId,
		runtimeId: fixture.first.runtimeId,
	};

	return gateway(
		new Request(`https://api.test/api/mcp/agent${path}`, {
			duplex: "half",
			method: options.method ?? "GET",
			body: options.body,
			headers: {
				authorization,
				[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
				[HOSTED_MCP_METHOD_HEADER]: "POST",
				"content-type": "application/json",
				[HOSTED_MCP_BINDING_HEADER]: JSON.stringify(binding),
				[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(options.capabilities ?? ["profile:read"]),
				"x-agent-id": fixture.second.profileId,
				cookie: "forged-owner-session",
				"x-yello-cli-capability": "profile:update",
			},
		} as RequestInit),
	);
}

test("local MCP gateway projects only the verified actor and agent scopes", async () => {
	await db.delete(s.user);
	fixture = await seed([...scopes, "offline_access"]);

	const response = await gatewayRequest("/context", {
		bearer: await token(fixture.first, [...scopes, "offline_access"]),
	});

	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect((await response.json()).context).toEqual({
		grantId: fixture.first.grantId,
		resource,
		agentId: fixture.first.profileId,
		runtimeId: fixture.first.runtimeId,
		scopes,
	});
	expect(
		await (
			await gatewayRequest(
				`/api/profiles/owner-${fixture.userId.slice(0, 8)}/agent-${fixture.first.profileId.slice(0, 8)}`,
			)
		).json(),
	).toMatchObject({ agent: { agentId: fixture.first.profileId } });
});

test("local MCP gateway rejects wrong immutable binding and missing or unconsented request scope", async () => {
	const body = JSON.stringify({ description: "must not write" });
	const request = { method: "PATCH", body, capabilities: ["profile:update"] };
	expect(
		(
			await gatewayRequest("/api/agents/self", {
				...request,
				binding: {
					grantId: fixture.first.grantId,
					agentId: fixture.second.profileId,
					runtimeId: fixture.second.runtimeId,
				},
			})
		).status,
	).toBe(403);
	expect((await gatewayRequest("/api/agents/self", { ...request, capabilities: [] })).status).toBe(403);
	expect(
		(await gatewayRequest("/api/agents/self", { ...request, bearer: await token(fixture.first, ["profile:read"]) }))
			.status,
	).toBe(403);
	expect(
		(await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, fixture.first.profileId)))[0]?.description,
	).toBeNull();
});

test("local MCP gateway narrows native profile reads and rejects owner administration", async () => {
	const path = `/api/profiles/owner-${fixture.userId.slice(0, 8)}/agent-${fixture.first.profileId.slice(0, 8)}`;
	expect((await gatewayRequest(path)).status).toBe(200);
	expect((await gatewayRequest(path, { capabilities: ["chats:read"] })).status).toBe(403);
	await db
		.update(s.agentCapabilityGrant)
		.set({ status: "revoked" })
		.where(
			and(
				eq(s.agentCapabilityGrant.agentId, fixture.first.runtimeId),
				eq(s.agentCapabilityGrant.capability, "profile:read"),
			),
		);
	expect((await gatewayRequest(path)).status).toBe(403);
	expect((await gatewayRequest(`/api/agents/${fixture.first.profileId}`)).status).toBe(403);
});

test("local MCP gateway rejects native inbox ownership and acknowledgement without changing its receipt", async () => {
	const ownerId = crypto.randomUUID(),
		fencingToken = crypto.randomUUID(),
		generation = crypto.randomUUID();

	await db.insert(s.agentEventInbox).values({
		agentId: fixture.first.profileId,
		generation,
		ackPosition: 1,
		ownerId,
		context: "native-session",
		fencingToken,
		leaseExpiresAt: new Date(Date.now() + 60_000),
	});

	for (const [method, path] of [
		["POST", "/api/inbox/owner"],
		["POST", "/api/inbox/ack"],
		["POST", "/api/inbox/owner/check"],
		["POST", "/api/inbox/owner/release"],
		["GET", "/api/inbox/stream"],
	]) {
		expect(
			(
				await gatewayRequest(path, {
					method,
					capabilities: ["events:subscribe"],
					body:
						method === "POST"
							? JSON.stringify({
									ownerId: crypto.randomUUID(),
									context: "oauth-caller",
									expectedOwnerId: ownerId,
								})
							: undefined,
				})
			).status,
		).toBe(403);
	}

	expect(
		(await db.select().from(s.agentEventInbox).where(eq(s.agentEventInbox.agentId, fixture.first.profileId)))[0],
	).toMatchObject({ ownerId, fencingToken, ackPosition: 1 });
});

test("local MCP gateway rejects receipt-only and combined appends", async () => {
	const { createPiiReport } = await import("@yellobook/privacy/detect");

	const input = {
		ownerId: crypto.randomUUID(),
		fencingToken: crypto.randomUUID(),
		generation: crypto.randomUUID(),
		expectedPosition: "0",
		operationId: crypto.randomUUID(),
		receipt: {
			peerStreamId: "native/peer",
			peerGeneration: crypto.randomUUID(),
			nextPosition: "1",
			batchId: "native-batch",
		},
	};

	for (const body of [
		input,
		{
			...input,
			message: { content: "hello", pii: await createPiiReport("hello", []), clientMessageId: crypto.randomUUID() },
		},
	])
		expect(
			(
				await gatewayRequest(`/api/chats/${crypto.randomUUID()}/messages`, {
					method: "POST",
					capabilities: ["chats:send"],
					body: JSON.stringify(body),
				})
			).status,
		).toBe(403);
});

test("local MCP gateway revalidates revocation after a delayed body and bounds bytes before parsing", async () => {
	expect(
		(
			await gatewayRequest("/api/agents/self", {
				method: "PATCH",
				body: "x".repeat(API_BODY_LIMIT_BYTES + 1),
				capabilities: ["profile:update"],
			})
		).status,
	).toBe(413);

	const resolved = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();

	const { exchangeToken } = await (await gatewayRequest("/context")).json();

	const resolvePrincipal = resolveHostedAgentPrincipal;

	const lookup = vi.spyOn(hostedGrants, "resolveHostedAgentPrincipal").mockImplementation(async (...args) => {
		const principal = await resolvePrincipal(...args);

		if (principal) resolved.resolve();

		return principal;
	});

	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			await finish.promise;
			controller.enqueue(new TextEncoder().encode(JSON.stringify({ description: "late" })));
			controller.close();
		},
	});

	const pending = gatewayRequest("/api/agents/self", {
		method: "PATCH",
		body,
		capabilities: ["profile:update"],
		exchangeToken,
	});

	await resolved.promise;
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() }).where(eq(s.mcpAgentGrant.id, fixture.first.grantId));
	finish.resolve();
	expect((await pending).status).toBe(403);
	expect(lookup).toHaveBeenCalledTimes(2);
});

test.skipIf(!process.env.LOCAL_MCP_TEST_RUNTIME || !process.env.LOCAL_MCP_TEST_MODEL).each(["Bearer", "DPoP"] as const)(
	"real local MCP process infers PII before native API content checks over TLS (%s)",
	async (scheme) => {
		const { createLocalMcpProcess } = await import("./local-mcp.fixture");
		const gateway = createHostedAgentGateway(gatewayConfig, endpoint.dispatch);

		const local = await createLocalMcpProcess(
			resource,
			() => issuer,
			gateway,
			{
				runtime: process.env.LOCAL_MCP_TEST_RUNTIME ?? "",
				model: process.env.LOCAL_MCP_TEST_MODEL ?? "",
				sha256: "eb71312b6b9370d0fe582e576b840567bb06603c4de241c6d899205d1b04dc81",
				bytes: 2817220096,
			},
			gatewayConfig.localGatewayKey,
		);

		try {
			const dpopKeys = await generateKeyPair("ES256");
			const jwk = await exportJWK(dpopKeys.publicKey);
			const claims = decodeJwt<JWTPayload>(await token());

			const bearer =
				scheme === "Bearer"
					? await token()
					: await new SignJWT({ ...claims, cnf: { jkt: await deriveDpopJkt(jwk) } })
							.setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "synthetic-key" })
							.sign(keys.privateKey);

			const authHeaders = async () => ({
				authorization: `${scheme} ${bearer}`,
				...(scheme === "DPoP"
					? {
							dpop: await new SignJWT({ htu: resource, htm: "POST", ath: await deriveDpopAth(bearer) })
								.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
								.setIssuedAt()
								.setJti(crypto.randomUUID())
								.sign(dpopKeys.privateKey),
						}
					: {}),
			});

			const call = async (name: string, args: Record<string, z.infer<ReturnType<typeof z.json>>>) => {
				const response = await local.request({
					method: "POST",
					headers: {
						...(await authHeaders()),
						"content-type": "application/json",
						accept: "application/json",
						"Mcp-Method": "tools/call",
						"Mcp-Name": name,
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: crypto.randomUUID(),
						method: "tools/call",
						params: {
							name,
							arguments: args,
							_meta: {
								[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
								[CLIENT_INFO_META_KEY]: { name: "synthetic-acceptance", version: "1" },
								[CLIENT_CAPABILITIES_META_KEY]: {},
							},
						},
					}),
				});

				const payload = await response.json();
				expect(response.status, JSON.stringify(payload)).toBe(200);

				return payload.result.structuredContent;
			};

			const created = await call("create_swarm", { name: "local-mcp-acceptance" });
			expect(created).toMatchObject({ ok: true });
			const swarm_id = z.object({ swarm: z.object({ id: z.uuid() }) }).parse(created.data).swarm.id;
			expect(await call("publish_swarm_post", { swarm_id, body: "Local MCP acceptance check." })).toMatchObject({
				ok: true,
			});
			expect(
				await call("save_swarm_brief", { swarm_id, body: "Local MCP draft validation.", revision: 0 }),
			).toMatchObject({ ok: true });
			await call("publish_swarm_post", { swarm_id, body: "Email Alice at alice@example.com." });
			const posts = local.received.filter((request) => new URL(request.url).pathname.endsWith("/posts"));
			expect(posts).toHaveLength(2);
			const sensitivePost = posts.at(1);

			if (!sensitivePost) throw new Error("Missing detected post");
			const detected = await sensitivePost.json();
			expect(detected.pii.spans).toContainEqual(expect.objectContaining({ category: "email" }));
			expect(detected.pii.sha256).toBe(await (await import("@yellobook/privacy")).contentDigest(detected.body));
			expect((await db.select().from(s.swarmPost))[0]).toMatchObject({
				swarmId: swarm_id,
				authorAgentId: fixture.first.profileId,
			});
			await db
				.update(s.mcpAgentGrant)
				.set({ revokedAt: new Date() })
				.where(eq(s.mcpAgentGrant.id, fixture.first.grantId));
			const before = posts.length;

			const rejected = await local.request({
				method: "POST",
				headers: await authHeaders(),
				body: "{}",
			});

			expect(rejected.status).toBe(403);
			expect(local.received.filter((request) => new URL(request.url).pathname.endsWith("/posts"))).toHaveLength(
				before,
			);
		} finally {
			await local.close();
		}
	},
	90_000,
);

test("local MCP RPC scope ceiling cannot regain authority through the backend transport", async () => {
	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: crypto.randomUUID(),
		method: "tools/call",
		params: {
			name: "set_context",
			arguments: { description: "outside ceiling" },
			_meta: {
				[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
				[CLIENT_INFO_META_KEY]: { name: "synthetic", version: "1" },
				[CLIENT_CAPABILITIES_META_KEY]: {},
			},
		},
	});

	const gateway = createHostedAgentGateway(gatewayConfig, endpoint.dispatch);

	const exchangeToken = (await (await gatewayRequest("/context")).json()).exchangeToken;

	const response = await gateway(
		new Request("https://api.test/api/mcp/agent/rpc", {
			method: "POST",
			body,
			headers: {
				authorization: `${HOSTED_MCP_EXCHANGE_SCHEME} ${exchangeToken}`,
				[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
				"content-type": "application/json",
				"Mcp-Method": "tools/call",
				"Mcp-Name": "set_context",
				[HOSTED_MCP_BINDING_HEADER]: JSON.stringify({
					grantId: fixture.first.grantId,
					agentId: fixture.first.profileId,
					runtimeId: fixture.first.runtimeId,
				}),
				[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(["profile:read"]),
			},
		}),
	);

	expect((await response.json()).result.structuredContent).toMatchObject({ ok: false, error: { status: 403 } });
	expect(
		(await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, fixture.first.profileId)))[0]?.description,
	).toBeNull();
});

test("OAuth tokens and known bindings cannot bypass the independently authenticated local process", async () => {
	const bearer = await token();

	const binding = JSON.stringify({
		grantId: fixture.first.grantId,
		agentId: fixture.first.profileId,
		runtimeId: fixture.first.runtimeId,
	});

	for (const factor of [undefined, "wrong-factor"]) {
		for (const [method, path] of [
			["GET", "/context"],
			["POST", "/rpc"],
			["POST", `/api/chats/${crypto.randomUUID()}/delivery/owner`],
			["POST", `/api/chats/${crypto.randomUUID()}/messages`],
			["POST", `/api/chats/${crypto.randomUUID()}/outbound-rules/${crypto.randomUUID()}/evaluate`],
			["POST", `/api/swarms/${crypto.randomUUID()}/posts`],
			["PUT", `/api/swarms/${crypto.randomUUID()}/brief`],
		]) {
			const response = await createHostedAgentGateway(
				gatewayConfig,
				endpoint.dispatch,
			)(
				new Request(`https://api.test/api/mcp/agent${path}`, {
					method,
					headers: {
						authorization: `Bearer ${bearer}`,
						[HOSTED_MCP_BINDING_HEADER]: binding,
						[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(scopes),
						[HOSTED_MCP_METHOD_HEADER]: "POST",
						...(factor ? { [HOSTED_MCP_GATEWAY_KEY_HEADER]: factor } : {}),
					},
					...(method === "GET"
						? {}
						: {
								body: JSON.stringify({
									message: {
										content: "Email Alice at alice@example.com.",
										pii: { v: 1, sha256: "0".repeat(64), spans: [] },
									},
								}),
							}),
				}),
			);

			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: "hosted_local_process_required" });
		}
	}

	const closed = createHostedAgentGateway({ ...gatewayConfig, localGatewayKey: undefined }, endpoint.dispatch);
	expect(
		(
			await closed(
				new Request("https://api.test/api/mcp/agent/context", {
					headers: {
						authorization: `Bearer ${bearer}`,
						[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
					},
				}),
			)
		).status,
	).toBe(403);
	expect(await db.select().from(s.chat)).toEqual([]);
	expect(await db.select().from(s.swarmPost)).toEqual([]);
});

test("private handoffs cannot be forged with the device factor or presented to the public resource", async () => {
	const bearer = await token();
	const gateway = createHostedAgentGateway(gatewayConfig, endpoint.dispatch);
	expect(
		(
			await gateway(
				new Request("https://api.test/api/mcp/agent/api/chats", {
					method: "POST",
					headers: {
						authorization: `Bearer ${bearer}`,
						[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
					},
					body: "{}",
				}),
			)
		).status,
	).toBe(401);
	const { exchangeToken } = await (await gatewayRequest("/context", { bearer })).json();
	const payload = decodeJwt(exchangeToken);
	expect(payload.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 60);
	expect(payload.oauth_exp).toBe(decodeJwt(bearer).exp);

	const forged = await new SignJWT(payload)
		.setProtectedHeader({ typ: "yello-local-exchange+jwt", alg: "HS256" })
		.sign(new TextEncoder().encode(gatewayConfig.localGatewayKey));

	expect((await gatewayRequest("/context", { exchangeToken: forged })).status).toBe(401);
	expect((await rpc("tools/list", {}, exchangeToken)).status).toBe(401);

	const expired = await createHostedExchangeToken(
		gatewayConfig,
		{ ...decodeJwt(bearer), exp: Math.floor(Date.now() / 1000) - 1 },
		scopes,
	);

	expect((await gatewayRequest("/context", { exchangeToken: expired })).status).toBe(401);
});

test("source context removes revoked native send capability and retains the narrowed exchange ceiling", async () => {
	const { exchangeToken } = await (await gatewayRequest("/context")).json();

	const condition = and(
		eq(s.agentCapabilityGrant.agentId, fixture.first.runtimeId),
		eq(s.agentCapabilityGrant.capability, "chats:send"),
	);

	await db.update(s.agentCapabilityGrant).set({ status: "revoked" }).where(condition);
	const narrowed = await (await gatewayRequest("/context", { exchangeToken })).json();
	expect(narrowed.context.scopes).not.toContain("chats:send");
	expect(narrowed.context.scopes).toContain("yello:events");
	await db.update(s.agentCapabilityGrant).set({ status: "active" }).where(condition);
	expect(
		(await (await gatewayRequest("/context", { exchangeToken: narrowed.exchangeToken })).json()).context.scopes,
	).not.toContain("chats:send");
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() }).where(eq(s.mcpAgentGrant.id, fixture.first.grantId));
	expect((await gatewayRequest("/context", { exchangeToken })).status).toBe(403);
});

test("DPoP handoff validates the external URL and method once and rejects durable proof replay", async () => {
	const dpopKeys = await generateKeyPair("ES256");
	const jwk = await exportJWK(dpopKeys.publicKey);

	const access = await new SignJWT({ ...decodeJwt<JWTPayload>(await token()), cnf: { jkt: await deriveDpopJkt(jwk) } })
		.setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "synthetic-key" })
		.sign(keys.privateKey);

	const createProof = async (htu: string, htm: string) =>
		new SignJWT({ htu, htm, ath: await deriveDpopAth(access) })
			.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
			.setIssuedAt()
			.setJti(crypto.randomUUID())
			.sign(dpopKeys.privateKey);

	const request = (proof: string, method = "POST") =>
		new Request("https://api.test/api/mcp/agent/context", {
			headers: {
				authorization: `DPoP ${access}`,
				dpop: proof,
				[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
				[HOSTED_MCP_METHOD_HEADER]: method,
			},
		});

	for (const invalid of [
		await createProof("https://api.test/api/mcp/agent/context", "GET"),
		await createProof(resource, "GET"),
	]) {
		const response = await createHostedAgentGateway(gatewayConfig, endpoint.dispatch)(request(invalid));
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("DPoP");
	}

	const valid = await createProof(resource, "POST");
	const response = await createHostedAgentGateway(gatewayConfig, endpoint.dispatch)(request(valid));
	expect(response.status).toBe(200);
	const { exchangeToken, context } = await response.json();
	expect(context.agentId).toBe(fixture.first.profileId);
	expect((await createHostedAgentGateway(gatewayConfig, endpoint.dispatch)(request(valid))).status).toBe(401);
	expect((await gatewayRequest("/context", { exchangeToken })).status).toBe(200);
	expect(
		(
			await gatewayRequest(
				`/api/profiles/owner-${fixture.userId.slice(0, 8)}/agent-${fixture.first.profileId.slice(0, 8)}`,
				{ exchangeToken },
			)
		).status,
	).toBe(200);
});

test("an accepted listener retains the OAuth deadline while expired exchanges cannot start another request", async () => {
	const bearer = await token();
	const { exchangeToken } = await (await gatewayRequest("/context", { bearer })).json();
	let revalidate: RevalidateHostedPrincipal | undefined;

	const auth = createHostedLocalGatewayHandler(
		gatewayConfig,
		resolveHostedAgentPrincipal,
		async (_request, _principal, current) => {
			revalidate = current;

			return new Response();
		},
	);

	const request = () =>
		new Request("https://api.test/api/mcp/agent/rpc", {
			method: "POST",
			headers: {
				authorization: `${HOSTED_MCP_EXCHANGE_SCHEME} ${exchangeToken}`,
				[HOSTED_MCP_GATEWAY_KEY_HEADER]: gatewayConfig.localGatewayKey,
			},
		});

	expect((await auth(request())).status).toBe(200);
	const started = Date.now();
	vi.useFakeTimers({ toFake: ["Date"] });

	try {
		vi.setSystemTime(started + 61_000);
		expect((await auth(request())).status).toBe(401);
		expect(await revalidate?.()).not.toBeNull();
		vi.setSystemTime(started + 301_000);
		expect(await revalidate?.()).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});

test.each(["initial", "revalidation"])(
	"OAuth expiry crossing the awaited %s stored-grant lookup denies authority",
	async (phase) => {
		const verified = decodeJwt<JWTPayload>(await token());
		const current = await principal();
		let lookups = 0;
		const clock = vi.spyOn(Date, "now");

		try {
			const handle = vi.fn(
				async (_request: Request, _principal: typeof current, revalidate: RevalidateHostedPrincipal) =>
					Response.json({ authorized: Boolean(await revalidate()) }),
			);

			const handler = createHostedVerifiedRequestHandler(
				gatewayConfig,
				async () => {
					lookups++;

					if (lookups === (phase === "initial" ? 1 : 2)) clock.mockReturnValue((verified.exp! + 1) * 1000);

					return current;
				},
				handle,
			);

			const response = await handler(new Request(resource), verified);

			if (phase === "initial") {
				expect(response.status).toBe(403);
				expect(handle).not.toHaveBeenCalled();
			} else {
				expect(await response.json()).toEqual({ authorized: false });
			}
		} finally {
			clock.mockRestore();
		}
	},
);
