import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { requireAgentCapability, requireOwnerHuman, type AuthType } from "@server/features/auth/middleware";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import { createHostedResourceHandler, requireHostedContentWrites, type HostedGrantClaims } from "./hosted-principal";

const client = dbPool as unknown as PGlite;

const resource = "https://yello.test/mcp";

const issuer = "https://auth.test/api/auth";

const jwksServer = createServer();

let jwksUrl: string;

let signingKeys: Awaited<ReturnType<typeof generateKeyPair>>;

let fixture: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	await db.insert(s.oauthResource).values({ identifier: resource, name: "Synthetic MCP" });
	signingKeys = await generateKeyPair("EdDSA");
	const key = { ...(await exportJWK(signingKeys.publicKey)), kid: "synthetic-key", alg: "EdDSA" };

	jwksServer.on("request", (_request, response) => {
		response.setHeader("Content-Type", "application/json");
		response.end(JSON.stringify({ keys: [key] }));
	});
	await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
	const address = jwksServer.address();

	if (!address || typeof address === "string") throw new Error("Missing synthetic JWKS listener");

	jwksUrl = `http://127.0.0.1:${address.port}/jwks`;
}, 30_000);

beforeEach(async () => {
	await db.delete(s.user);
	fixture = await seed();
});

afterAll(async () => {
	await new Promise<void>((resolve, reject) => jwksServer.close((error) => (error ? reject(error) : resolve())));
	await client.close();
});

async function seed() {
	const userId = crypto.randomUUID();
	const sessionId = crypto.randomUUID();
	const runtimeId = crypto.randomUUID();
	const profileId = crypto.randomUUID();
	const grantId = crypto.randomUUID();
	const hostId = `synthetic-host-${crypto.randomUUID()}`;
	const clientId = `https://client.test/${crypto.randomUUID()}/client.json`;
	const now = new Date();
	const expiresAt = new Date(now.getTime() + 300_000);
	const approvedScopes = ["profile:read", "profile:update", "chats:send", "connections:list", "yello:events"];
	await db
		.insert(s.user)
		.values({ id: userId, name: "Owner", email: `${userId}@example.test`, createdAt: now, updatedAt: now });
	await db
		.insert(s.session)
		.values({ id: sessionId, userId, token: crypto.randomUUID(), expiresAt, createdAt: now, updatedAt: now });
	await db.insert(s.oauthClient).values({ clientId, userId, redirectUris: ["https://client.test/callback"] });
	await db.insert(s.oauthClientResource).values({ clientId, resourceId: resource });
	await db.insert(s.agentHost).values({ id: hostId, userId, status: "active", createdAt: now, updatedAt: now });
	await db.insert(s.agentAuth).values({
		id: runtimeId,
		userId,
		hostId,
		name: "Runtime",
		publicKey: "synthetic-unused-key",
		status: "active",
		mode: "delegated",
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(s.agentProfile).values({
		id: profileId,
		userId,
		agentAuthId: runtimeId,
		name: "Persistent identity",
		username: `fixture-${profileId}`,
		kind: "persistent",
		createdAt: now,
		updatedAt: now,
	});
	await db
		.insert(s.mcpAgentGrant)
		.values({ id: grantId, userId, clientId, sessionId, resource, profileId, runtimeId, approvedScopes, expiresAt });
	await db.insert(s.oauthConsent).values({
		clientId,
		userId,
		referenceId: grantId,
		resources: [resource],
		scopes: approvedScopes,
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(s.agentCapabilityGrant).values(
		[
			{ capability: "profile:read", expiresAt },
			{ capability: "profile:update", constraints: JSON.stringify({ name: { eq: "Approved" } }) },
			{ capability: "profile:publish" },
			{ capability: "connections:list" },
			{ capability: "chats:send", expiresAt: new Date(now.getTime() - 1) },
		].map((row) => ({
			...row,
			agentId: runtimeId,
			grantedBy: userId,
			createdAt: now,
			updatedAt: now,
			status: "active",
		})),
	);

	const claims: HostedGrantClaims = {
		sub: userId,
		client_id: clientId,
		sid: sessionId,
		mcp_grant: grantId,
		scope: "profile:read profile:update profile:publish chats:send yello:events",
	};

	return { userId, sessionId, clientId, runtimeId, profileId, grantId, hostId, claims };
}

test("scopes intersect token, owner approval, OAuth consent, and live runtime grants", async () => {
	const principal = await resolveHostedAgentPrincipal(fixture.claims, resource);
	expect(principal).toMatchObject({
		grantId: fixture.grantId,
		allowEvents: true,
		consentedScopes: ["profile:read", "profile:update", "chats:send", "yello:events"],
		auth: {
			activeOrganizationId: null,
			agent: { id: fixture.profileId },
			agentSession: { agentId: fixture.runtimeId, userId: fixture.userId },
		},
	});
	expect(principal?.auth.agentSession.agent.capabilityGrants.map((grant) => grant.capability)).toEqual([
		"profile:read",
	]);
	await db
		.update(s.oauthConsent)
		.set({ scopes: ["yello:events"] })
		.where(eq(s.oauthConsent.referenceId, fixture.grantId));
	expect(
		(await resolveHostedAgentPrincipal(fixture.claims, resource))?.auth.agentSession.agent.capabilityGrants,
	).toEqual([]);
});

test.each(["sub", "client_id", "sid", "mcp_grant"] as const)(
	"rejects a different verified %s principal selector",
	async (field) => {
		expect(
			await resolveHostedAgentPrincipal(
				{
					...fixture.claims,
					[field]: field === "client_id" ? "https://other.test/client.json" : crypto.randomUUID(),
				},
				resource,
			),
		).toBeNull();
	},
);

test.each(["grant", "session"] as const)("rejects expired %s authority", async (authority) => {
	const past = new Date(Date.now() - 1_000);

	if (authority === "grant") {
		const [grant] = await db.select().from(s.mcpAgentGrant).where(eq(s.mcpAgentGrant.id, fixture.grantId));

		await db.delete(s.mcpAgentGrant).where(eq(s.mcpAgentGrant.id, fixture.grantId));
		await db.insert(s.mcpAgentGrant).values({ ...grant!, expiresAt: past });
	}

	if (authority === "session") await db.update(s.session).set({ expiresAt: past });

	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
});

test.each(["grant", "session", "consent", "client", "resource", "runtime", "host", "owner", "binding"] as const)(
	"rechecks %s revocation after a prior successful lookup",
	async (authority) => {
		expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();

		if (authority === "grant") await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() });

		if (authority === "session") await db.delete(s.session);

		if (authority === "consent") await db.delete(s.oauthConsent);

		if (authority === "client") await db.update(s.oauthClient).set({ disabled: true });

		if (authority === "resource") await db.update(s.oauthResource).set({ disabled: true });

		if (authority === "runtime") await db.update(s.agentAuth).set({ status: "revoked" });

		if (authority === "host") await db.update(s.agentHost).set({ status: "revoked" });

		if (authority === "owner") await db.update(s.user).set({ banned: true });

		if (authority === "binding") await db.update(s.agentProfile).set({ agentAuthId: null });
		expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
		await db.update(s.oauthResource).set({ disabled: false });
	},
);

test("a hosted agent passes existing capability checks and cannot enter owner administration", async () => {
	const principal = await resolveHostedAgentPrincipal(fixture.claims, resource);

	if (!principal) throw new Error("Missing fixture principal");

	const app = new Hono<{ Variables: AuthType }>().use("*", async (c, next) => {
		for (const [key, value] of Object.entries(principal.auth)) c.set(key as keyof AuthType, value);
		await next();
	});

	app.get("/read", requireAgentCapability("profile:read"), (c) => c.json({ ok: true }));
	app.get("/publish", requireAgentCapability("profile:publish"), (c) => c.json({ unexpected: true }));
	app.get("/owner", requireOwnerHuman, (c) => c.json({ unexpected: true }));
	expect((await app.request("/read")).status).toBe(200);
	expect((await app.request("/publish")).status).toBe(403);
	expect((await app.request("/owner")).status).toBe(403);
	expect(() => requireHostedContentWrites()).toThrow("hosted_content_blocked_pending_privacy_choice");
});

async function token(overrides: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);

	return new SignJWT({ ...fixture.claims, iss: issuer, aud: resource, iat: now, exp: now + 300, ...overrides })
		.setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "synthetic-key" })
		.sign(signingKeys.privateKey);
}

test("real signature verification binds identity to stored grants and ignores caller metadata", async () => {
	const handle = vi.fn(async (_request, principal) => Response.json({ agentId: principal.auth.agent.id }));
	const handler = createHostedResourceHandler({ issuer, resource, jwksUrl }, resolveHostedAgentPrincipal, handle);

	const request = (jwt: string) =>
		new Request(resource, {
			method: "POST",
			headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json", "x-agent-id": "forged" },
			body: JSON.stringify({ params: { agent_id: "forged", _meta: { agent_id: "forged" } } }),
		});

	expect(await (await handler(request(await token()))).json()).toEqual({ agentId: fixture.profileId });
	expect(handle).toHaveBeenCalledTimes(1);
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() });
	expect((await handler(request(await token()))).status).toBe(403);
	expect(handle).toHaveBeenCalledTimes(1);
});

test("unauthenticated and tampered JWTs cannot reach the grant resolver", async () => {
	const resolve = vi.fn(resolveHostedAgentPrincipal);
	const handle = vi.fn(async () => Response.json({ unexpected: true }));
	const handler = createHostedResourceHandler({ issuer, resource, jwksUrl }, resolve, handle);
	expect((await handler(new Request(resource, { method: "POST" }))).status).toBe(401);
	const jwt = await token();
	const parts = jwt.split(".");
	parts[1] = Buffer.from(JSON.stringify({ ...fixture.claims, sub: crypto.randomUUID() })).toString("base64url");
	expect(
		(await handler(new Request(resource, { headers: { authorization: `Bearer ${parts.join(".")}` } }))).status,
	).toBe(401);
	expect(resolve).not.toHaveBeenCalled();
	expect(handle).not.toHaveBeenCalled();
});

test.each(["runtime", "host"] as const)(
	"active %s retains the established no-age-deadline lifecycle",
	async (authority) => {
		const past = new Date(Date.now() - 1_000);

		if (authority === "runtime") {
			await db.update(s.agentAuth).set({ expiresAt: past });
			const [runtime] = await db.select().from(s.agentAuth).where(eq(s.agentAuth.id, fixture.runtimeId));
			expect(runtime?.expiresAt).toBeNull();
		} else {
			await db.update(s.agentHost).set({ expiresAt: past });
			const [host] = await db.select().from(s.agentHost).where(eq(s.agentHost.id, fixture.hostId));
			expect(host?.expiresAt).toBeNull();
		}

		expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();
	},
);

test.each([
	["wrong issuer", { iss: "https://other.test/auth" }],
	["wrong audience", { aud: "https://other.test/mcp" }],
	["expired token", { exp: 1 }],
	["not yet valid token", { nbf: 4_102_444_800 }],
	["missing issuer", { iss: undefined }],
	["missing audience", { aud: undefined }],
	["missing expiry", { exp: undefined }],
] as const)("rejects %s before resolving stored authority", async (_case, overrides) => {
	const resolve = vi.fn(resolveHostedAgentPrincipal);
	const handle = vi.fn(async () => Response.json({ unexpected: true }));
	const handler = createHostedResourceHandler({ issuer, resource, jwksUrl }, resolve, handle);

	const response = await handler(
		new Request(resource, { headers: { authorization: `Bearer ${await token(overrides)}` } }),
	);

	expect(response.status).toBe(401);
	expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
	expect(resolve).not.toHaveBeenCalled();
	expect(handle).not.toHaveBeenCalled();
});

test.each(["sub", "client_id", "sid", "mcp_grant", "scope"] as const)(
	"a signed JWT missing %s cannot resolve an acting identity",
	async (field) => {
		const resolve = vi.fn(resolveHostedAgentPrincipal);
		const handle = vi.fn(async () => Response.json({ unexpected: true }));
		const handler = createHostedResourceHandler({ issuer, resource, jwksUrl }, resolve, handle);

		const response = await handler(
			new Request(resource, { headers: { authorization: `Bearer ${await token({ [field]: undefined })}` } }),
		);

		expect(response.status).toBe(field === "sub" ? 401 : 403);
		expect(resolve).not.toHaveBeenCalled();
		expect(handle).not.toHaveBeenCalled();
	},
);

test.each([
	["id", () => ({ id: crypto.randomUUID() })],
	["owner", () => ({ userId: crypto.randomUUID() })],
	["client", () => ({ clientId: "https://other.test/client.json" })],
	["session", () => ({ sessionId: crypto.randomUUID() })],
	["resource", () => ({ resource: "https://other.test/mcp" })],
	["profile", () => ({ profileId: crypto.randomUUID() })],
	["runtime", () => ({ runtimeId: crypto.randomUUID() })],
	["approved scopes", () => ({ approvedScopes: ["profile:publish"] })],
	["creation time", () => ({ createdAt: new Date(0) })],
	["expiry", () => ({ expiresAt: new Date(Date.now() + 600_000) })],
] as const)("an issued grant cannot change its %s authority", async (_field, patch) => {
	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();

	await expect(
		db.update(s.mcpAgentGrant).set(patch()).where(eq(s.mcpAgentGrant.id, fixture.grantId)),
	).rejects.toMatchObject({
		cause: { message: "mcp_agent_grant_binding_immutable" },
	});
	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();
});

test("grant revocation cannot be cleared or replaced to revive a signed token", async () => {
	const revokedAt = new Date();

	await db.update(s.mcpAgentGrant).set({ revokedAt }).where(eq(s.mcpAgentGrant.id, fixture.grantId));

	for (const nextRevocation of [null, new Date(revokedAt.getTime() + 1)]) {
		await expect(
			db.update(s.mcpAgentGrant).set({ revokedAt: nextRevocation }).where(eq(s.mcpAgentGrant.id, fixture.grantId)),
		).rejects.toMatchObject({
			cause: { message: "mcp_agent_grant_revocation_irreversible" },
		});
	}

	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
});

test.each([{ resources: [resource] }, { resources: [] }])(
	"ambiguous consent fails closed even when duplicate resources are %j",
	async ({ resources }) => {
		expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();

		await db.insert(s.oauthConsent).values({
			clientId: fixture.clientId,
			userId: fixture.userId,
			referenceId: fixture.grantId,
			resources,
			scopes: ["yello:events"],
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
	},
);

test("removing the resource from the unique consent revokes stored authority", async () => {
	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).not.toBeNull();

	await db.update(s.oauthConsent).set({ resources: [] }).where(eq(s.oauthConsent.referenceId, fixture.grantId));
	expect(await resolveHostedAgentPrincipal(fixture.claims, resource)).toBeNull();
});
