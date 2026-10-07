import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { deriveDpopAth, deriveDpopJkt, verifyDpopProof } from "better-auth/oauth2";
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
import { approveHostedOwnerSelection, type HostedOwnerFlow } from "./hosted-owner-flow";
import { createHostedResourceHandler, requireHostedContentWrites, type HostedGrantClaims } from "./hosted-principal";
import { createHostedDpopReplayStore, pruneHostedReplayRecords, startHostedReplayCleanupWorker } from "./hosted-replay";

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
	await db.delete(s.oauthDpopReplay);
	await db.delete(s.oauthClientAssertion);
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

test.each(["principal", "owner approval"] as const)("%s respects temporary ban expiry", async (path) => {
	const now = new Date();

	const flow: HostedOwnerFlow = {
		clientId: fixture.clientId,
		redirectUri: "https://client.test/callback",
		challenge: "a".repeat(43),
		challengeMethod: "S256",
		resource,
		state: null,
		nonce: null,
		scopes: ["profile:read"],
	};

	const resolve = () =>
		path === "principal"
			? resolveHostedAgentPrincipal(fixture.claims, resource)
			: approveHostedOwnerSelection(
					{ userId: fixture.userId, sessionId: fixture.sessionId },
					flow,
					fixture.profileId,
					["profile:read"],
				);

	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(now);

	try {
		for (const ban of [
			{ banned: null, banExpires: null, allowed: true },
			{ banned: false, banExpires: new Date(now.getTime() + 60_000), allowed: true },
			{ banned: true, banExpires: new Date(now.getTime() - 60_000), allowed: true },
			{ banned: true, banExpires: now, allowed: true },
			{ banned: true, banExpires: new Date(now.getTime() + 60_000), allowed: false },
			{ banned: true, banExpires: null, allowed: false },
		]) {
			const { allowed, ...fields } = ban;
			await db.update(s.user).set(fields).where(eq(s.user.id, fixture.userId));

			if (allowed) expect(await resolve()).not.toBeNull();
			else if (path === "principal") expect(await resolve()).toBeNull();
			else await expect(resolve()).rejects.toMatchObject({ body: { code: "hosted_owner_authority_required" } });

			const owner = await db.query.user.findFirst({ where: { id: fixture.userId } });
			expect(owner).toMatchObject(fields);
		}

		await db.update(s.user).set({ banned: true, banExpires: new Date(now.getTime() - 60_000) });
		await db.update(s.mcpAgentGrant).set({ revokedAt: now });

		if (path === "principal") expect(await resolve()).toBeNull();
		else await expect(resolve()).rejects.toMatchObject({ body: { code: "hosted_owner_choice_immutable" } });

		await db.delete(s.session);

		if (path === "principal") expect(await resolve()).toBeNull();
		else await expect(resolve()).rejects.toMatchObject({ body: { code: "hosted_owner_authority_required" } });
	} finally {
		vi.useRealTimers();
	}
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
	expect(() => requireHostedContentWrites()).toThrow("hosted_content_requires_local_detection");
});

async function token(overrides: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);

	return new SignJWT({ ...fixture.claims, iss: issuer, aud: resource, iat: now, exp: now + 300, ...overrides })
		.setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "synthetic-key" })
		.sign(signingKeys.privateKey);
}

test("DPoP proof reservations persist across fresh handlers and reject concurrent replays", async () => {
	const keys = await generateKeyPair("ES256");
	const jwk = await exportJWK(keys.publicKey);
	const access = await token({ cnf: { jkt: await deriveDpopJkt(jwk) } });

	const proof = await new SignJWT({ htm: "POST", htu: resource, ath: await deriveDpopAth(access) })
		.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
		.setIssuedAt()
		.setJti(crypto.randomUUID())
		.sign(keys.privateKey);

	const request = () =>
		new Request(resource, { method: "POST", headers: { authorization: `DPoP ${access}`, dpop: proof } });

	const handle = vi.fn(async () => Response.json({ ok: true }));

	const handlers = [0, 1].map(() =>
		createHostedResourceHandler({ issuer, resource, jwksUrl }, resolveHostedAgentPrincipal, handle),
	);

	const responses = await Promise.all(handlers.map((handler) => handler(request())));

	expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
	expect(handle).toHaveBeenCalledTimes(1);
	const stored = await db.select().from(s.oauthDpopReplay);

	expect(stored).toHaveLength(1);
	expect(
		await createHostedDpopReplayStore().reserve({
			key: stored[0]!.id,
			expiresAt: stored[0]!.expiresAt,
			now: new Date(),
		}),
	).toBe(false);
	expect((await handlers[0]!(request())).status).toBe(401);
	expect(handle).toHaveBeenCalledTimes(1);
});

test("expiry cleanup cannot reopen a DPoP proof's final accepted second", async () => {
	const now = new Date(Math.floor(Date.now() / 1_000) * 1_000 + 500);

	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(now);

	try {
		const keys = await generateKeyPair("ES256");
		const jwk = await exportJWK(keys.publicKey);
		const access = await token({ cnf: { jkt: await deriveDpopJkt(jwk) } });

		const proof = await new SignJWT({ htm: "POST", htu: resource, ath: await deriveDpopAth(access) })
			.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
			.setIssuedAt(Math.floor(now.getTime() / 1_000) - 300)
			.setJti(crypto.randomUUID())
			.sign(keys.privateKey);

		const request = () =>
			new Request(resource, { method: "POST", headers: { authorization: `DPoP ${access}`, dpop: proof } });

		const handler = createHostedResourceHandler(
			{ issuer, resource, jwksUrl },
			resolveHostedAgentPrincipal,
			async () => Response.json({ ok: true }),
		);

		expect((await handler(request())).status).toBe(200);
		expect(await pruneHostedReplayRecords()).toBe(0);
		expect((await handler(request())).status).toBe(401);
		vi.setSystemTime(new Date(now.getTime() + 1_000));
		expect(await pruneHostedReplayRecords()).toBe(1);
		expect((await handler(request())).status).toBe(401);
	} finally {
		vi.useRealTimers();
	}
});

test.each([0, 0.5])(
	"delayed DPoP verification cannot reserve a proof after its last accepted bucket (iat fraction %s)",
	async (fraction) => {
		const base = Math.floor(Date.now() / 1_000) * 1_000;

		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(base + 500);

		try {
			const keys = await generateKeyPair("ES256");

			const proof = await new SignJWT({ htm: "POST", htu: resource })
				.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: await exportJWK(keys.publicKey) })
				.setIssuedAt(base / 1_000 - 300 + fraction)
				.setJti(crypto.randomUUID())
				.sign(keys.privateKey);

			const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
			const release = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
			const failedBeforeReservation = Promise.withResolvers<never>();
			const shared = createHostedDpopReplayStore();

			// Signature checks can finish in either order; bind each gate to its verification.
			const replayStores: Array<typeof shared> = entered.map((gate, selected) => ({
				async reserve(input) {
					// Exercise the reversed completion order that used to deadlock the fixture.
					if (selected === 0) await entered[1]!.promise;
					gate.resolve();
					await release[selected]!.promise;

					return shared.reserve(input);
				},
			}));

			const verify = (replayStore: typeof shared) =>
				verifyDpopProof({ proofJwt: proof, method: "POST", url: resource, replayStore }).then(
					() => true,
					(error) => {
						failedBeforeReservation.reject(error);

						return false;
					},
				);

			const first = verify(replayStores[0]!);
			const second = verify(replayStores[1]!);

			await Promise.race([Promise.all(entered.map((gate) => gate.promise)), failedBeforeReservation.promise]);
			vi.setSystemTime(base + 1_000);
			release[0]!.resolve();
			expect(await first).toBe(false);
			expect(await pruneHostedReplayRecords()).toBe(0);
			release[1]!.resolve();
			expect(await second).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	},
);

test("a DPoP reservation awaiting storage past expiry fails closed", async () => {
	const base = Math.floor(Date.now() / 1_000) * 1_000;

	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base + 500);

	try {
		const reservation = createHostedDpopReplayStore().reserve({
			key: "delayed-storage-proof",
			expiresAt: new Date(base),
			now: new Date(),
		});

		vi.setSystemTime(base + 1_000);
		expect(await reservation).toBe(false);
		expect(await pruneHostedReplayRecords()).toBe(1);
	} finally {
		vi.useRealTimers();
	}
});

test("replay cleanup is bounded and preserves unexpired assertions and proofs", async () => {
	const now = new Date(Math.floor(Date.now() / 1_000) * 1_000);
	const expired = new Date(now.getTime() - 1_000);
	const future = new Date(now.getTime() + 60_000);

	for (const table of [s.oauthClientAssertion, s.oauthDpopReplay]) {
		await db
			.insert(table)
			.values([
				...Array.from({ length: 501 }, (_, index) => ({ id: `expired-${index}`, expiresAt: expired })),
				{ id: "boundary", expiresAt: now },
				{ id: "active", expiresAt: future },
			]);
	}

	expect(await pruneHostedReplayRecords(now)).toBe(1_000);
	expect(await pruneHostedReplayRecords(now)).toBe(4);
	expect(await pruneHostedReplayRecords(now)).toBe(0);

	for (const table of [s.oauthClientAssertion, s.oauthDpopReplay]) {
		expect(await db.select().from(table)).toEqual([{ id: "active", expiresAt: future }]);
		await expect(db.insert(table).values({ id: "active", expiresAt: future })).rejects.toThrow();
	}
});

test("replay cleanup retries failures, drains its backlog, and stops its timer on shutdown", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	const prune = vi
		.fn()
		.mockRejectedValueOnce(new Error("synthetic_sweep_unavailable"))
		.mockResolvedValueOnce(500)
		.mockResolvedValue(0);

	const stop = startHostedReplayCleanupWorker(prune);

	try {
		await vi.advanceTimersByTimeAsync(0);
		expect(prune).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(prune).toHaveBeenCalledTimes(3);
		await stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(prune).toHaveBeenCalledTimes(3);
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		await stop();
		vi.useRealTimers();
	}
});

test("DPoP verification fails closed when its durable replay store is unavailable", async () => {
	const keys = await generateKeyPair("ES256");
	const jwk = await exportJWK(keys.publicKey);
	const access = await token({ cnf: { jkt: await deriveDpopJkt(jwk) } });

	const proof = await new SignJWT({ htm: "POST", htu: resource, ath: await deriveDpopAth(access) })
		.setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
		.setIssuedAt()
		.setJti(crypto.randomUUID())
		.sign(keys.privateKey);

	const handle = vi.fn(async () => Response.json({ ok: true }));
	const handler = createHostedResourceHandler({ issuer, resource, jwksUrl }, resolveHostedAgentPrincipal, handle);

	const insert = vi.spyOn(db, "insert").mockImplementationOnce(() => {
		throw new Error("synthetic_database_unavailable");
	});

	try {
		await expect(
			handler(new Request(resource, { method: "POST", headers: { authorization: `DPoP ${access}`, dpop: proof } })),
		).rejects.toThrow("synthetic_database_unavailable");
		expect(handle).not.toHaveBeenCalled();
	} finally {
		insert.mockRestore();
	}
});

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
