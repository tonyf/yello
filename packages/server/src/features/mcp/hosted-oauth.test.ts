import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { consumeClientAssertion } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { createLocalJWKSet, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { roundTripMcpOAuthQuery } from "../../../../web/src/lib/mcp-oauth-query.fixture";
import { ensureHostProbeActor } from "../../../scripts/host-probe-actor";
import { ensureHostProbeCredential } from "../../../scripts/host-probe-credential";

vi.mock("@server/db", async () => {
	const databaseUrl = process.env.HOSTED_OAUTH_TEST_DATABASE_URL;

	if (process.env.HOSTED_OAUTH_REQUIRE_DATABASE === "1" && !databaseUrl)
		throw new Error("HOSTED_OAUTH_TEST_DATABASE_URL is required for PostgreSQL acceptance");

	if (databaseUrl) {
		if (new URL(databaseUrl).pathname !== "/yello_hosted_oauth_test")
			throw new Error("Hosted OAuth tests require a dedicated database named yello_hosted_oauth_test");

		const { Pool } = await import("pg");
		const { drizzle } = await import("drizzle-orm/node-postgres");
		const { relations } = await import("@server/db/relations");
		const pool = new Pool({ connectionString: databaseUrl, max: 5 });

		return {
			db: drizzle({ client: pool, relations }),
			dbPool: { exec: (query: string) => pool.query(query), close: () => pool.end() },
		};
	}

	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import type { AuthType } from "@server/features/auth/middleware";
import { decryptSecret } from "@server/infra/secret-encryption";
import { Username } from "@server/protocol/username";
import { guardHostedOAuthCreation } from "./hosted-consent-adapter";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import { createHostedOAuthPlugins, HOSTED_OAUTH_DISABLED_PATHS } from "./hosted-oauth";
import { hostedAuthorizationKey } from "./hosted-owner-flow";
import { createHostedOwnerRoutes } from "./hosted-owner-routes";
import { pruneHostedReplayRecords } from "./hosted-replay";

const client = dbPool as unknown as { exec: (query: string) => Promise<unknown>; close: () => Promise<void> };

const resource = "https://yello.test/mcp";

const issuer = "https://auth.test/api/auth";

const scopes = ["profile:read", "yello:events", "offline_access"];

function createAuth() {
	return betterAuth({
		baseURL: "https://auth.test",
		secret: "synthetic-owner-flow-test-secret-at-least-32-characters",
		database: drizzleAdapter(db, { provider: "pg", schema: s }),
		advanced: {
			database: { generateId: () => crypto.randomUUID() },
			disableOriginCheck: false,
			disableCSRFCheck: false,
		},
		emailAndPassword: { enabled: true },
		disabledPaths: [...HOSTED_OAUTH_DISABLED_PATHS],
		plugins: [
			...createHostedOAuthPlugins({
				issuer,
				resource,
				loginPage: "/login",
				ownerApprovalPage: "/mcp/authorize",
				consentPage: "/mcp/consent",
			}),
		],
	});
}

let auth: ReturnType<typeof createAuth>;

let fixture: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	auth = createAuth();
	await auth.$context;
}, 30_000);

beforeEach(async () => {
	await db.delete(s.user);
	await db.delete(s.oauthClientAssertion);
	await db.update(s.oauthResource).set({ disabled: false });
	fixture = await seed();
});

afterAll(() => client.close());

test("signed client assertions with fractional expiry retain replay protection through their accepted second", async () => {
	const base = Math.floor(Date.now() / 1_000) * 1_000;

	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base + 250);

	try {
		const context = await auth.$context;
		const keys = await generateKeyPair("ES256");
		const audience = `${issuer}/oauth2/token`;

		const assertion = await new SignJWT({})
			.setProtectedHeader({ alg: "ES256", typ: "JWT" })
			.setIssuer(fixture.clientId)
			.setSubject(fixture.clientId)
			.setAudience(audience)
			.setIssuedAt(base / 1_000)
			.setExpirationTime(base / 1_000 + 0.5)
			.setJti(crypto.randomUUID())
			.sign(keys.privateKey);

		const verify = async () => {
			const { payload } = await jwtVerify(assertion, keys.publicKey, {
				issuer: fixture.clientId,
				subject: fixture.clientId,
				audience,
				algorithms: ["ES256"],
			});

			await consumeClientAssertion(
				{ context } as Parameters<typeof consumeClientAssertion>[0],
				{ loginPage: "/login", consentPage: "/mcp/consent" },
				{
					namespace: `private_key_jwt:${fixture.clientId}`,
					payload,
					expectedAudience: audience,
				},
			);
		};

		await verify();
		vi.setSystemTime(base + 750);
		expect(await pruneHostedReplayRecords()).toBe(0);
		await expect(verify()).rejects.toMatchObject({
			body: { error: "invalid_client", error_description: "client assertion jti has already been used" },
		});
		vi.setSystemTime(base + 1_000);
		expect(await pruneHostedReplayRecords()).toBe(1);
		await expect(verify()).rejects.toThrow();
	} finally {
		vi.useRealTimers();
	}
});

test("client assertion creation awaiting storage past expiry cannot complete after cleanup", async () => {
	const base = Math.floor(Date.now() / 1_000) * 1_000;
	const context = await auth.$context;
	const raw = drizzleAdapter(db, { provider: "pg", schema: s })(context.options);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();

	const adapter = guardHostedOAuthCreation(
		{
			...raw,
			async create<T extends Record<string, unknown>, R = T>(params: {
				model: string;
				data: Omit<T, "id">;
				select?: string[];
				forceAllowId?: boolean;
			}): Promise<R> {
				const created = await raw.create<T, R>(params);

				entered.resolve();
				await release.promise;

				return created;
			},
		},
		context.options,
	);

	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base + 250);

	try {
		const creation = adapter
			.create({
				model: "oauthClientAssertion",
				data: {
					id: "delayed-assertion",
					expiresAt: new Date(base + 500),
				},
				forceAllowId: true,
			})
			.then(
				() => true,
				() => false,
			);

		await entered.promise;
		vi.setSystemTime(base + 1_000);
		expect(await pruneHostedReplayRecords()).toBe(1);
		release.resolve();
		expect(await creation).toBe(false);
		await expect(
			adapter.create({
				model: "oauthClientAssertion",
				data: {
					id: "delayed-assertion",
					expiresAt: new Date(base + 500),
				},
				forceAllowId: true,
			}),
		).rejects.toMatchObject({ body: { error: "invalid_client", error_description: "client assertion has expired" } });
	} finally {
		release.resolve();
		vi.useRealTimers();
	}
});

async function seed() {
	const signup = await auth.handler(
		new Request(`${issuer}/sign-up/email`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: "https://auth.test" },
			body: JSON.stringify({
				name: "Owner",
				email: `${crypto.randomUUID()}@example.test`,
				password: "synthetic-only-password-123",
			}),
		}),
	);

	expect(signup.status).toBe(200);
	const result = await signup.json();

	const cookie = signup.headers
		.getSetCookie()
		.map((entry) => entry.split(";")[0])
		.join("; ");

	const [owner] = await db.select().from(s.user).where(eq(s.user.id, result.user.id));
	const [session] = await db.select().from(s.session).where(eq(s.session.userId, result.user.id));

	if (!owner || !session) throw new Error("Missing synthetic owner session");

	const clientId = `https://client.test/${crypto.randomUUID()}/client.json`;
	const now = new Date();
	await db.insert(s.oauthClient).values({
		clientId,
		userId: owner.id,
		redirectUris: ["https://client.test/callback"],
		scopes,
		tokenEndpointAuthMethod: "none",
		requirePKCE: true,
		grantTypes: ["authorization_code", "refresh_token"],
	});
	await db.insert(s.oauthClientResource).values({ clientId, resourceId: resource });
	const hostId = `synthetic-host-${crypto.randomUUID()}`;

	await db
		.insert(s.agentHost)
		.values({ id: hostId, userId: owner.id, status: "active", createdAt: now, updatedAt: now });
	const profiles = [];

	for (const name of ["First actor", "Second actor"]) {
		const runtimeId = crypto.randomUUID();
		const profileId = crypto.randomUUID();
		await db.insert(s.agentAuth).values({
			id: runtimeId,
			userId: owner.id,
			hostId,
			name,
			publicKey: "synthetic-unused-key",
			status: "active",
			mode: "delegated",
			createdAt: now,
			updatedAt: now,
		});

		const [profile] = await db
			.insert(s.agentProfile)
			.values({
				id: profileId,
				userId: owner.id,
				agentAuthId: runtimeId,
				name,
				username: `fixture-${profileId}`,
				kind: "persistent",
				createdAt: now,
				updatedAt: now,
			})
			.returning();

		if (!profile) throw new Error("Missing synthetic actor");

		profiles.push(profile);
		await db.insert(s.agentCapabilityGrant).values({
			agentId: runtimeId,
			capability: "profile:read",
			grantedBy: owner.id,
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
	}

	return { owner, session, cookie, clientId, profiles };
}

function ownerApp(agent: AuthType["agent"] = null, agentSession: AuthType["agentSession"] = null, managed = true) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", fixture.owner);
			c.set("agent", agent);
			c.set("agentSession", agentSession);
			c.set("activeOrganizationId", null);
			await next();
		})
		.route("/owner", createHostedOwnerRoutes(auth, { managed }));
}

async function beginFlow(includeScope = true, requestedScopes = scopes) {
	const verifier = randomBytes(32).toString("base64url");

	const query = new URLSearchParams({
		client_id: fixture.clientId,
		redirect_uri: "https://client.test/callback",
		response_type: "code",
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
		resource,
		scope: requestedScopes.join(" "),
		state: crypto.randomUUID(),
	});

	if (!includeScope) query.delete("scope");

	const response = await auth.handler(
		new Request(`${issuer}/oauth2/authorize?${query}`, {
			headers: { cookie: fixture.cookie, accept: "application/json" },
		}),
	);

	expect(response.status).toBe(200);
	const redirect = await response.json();
	const url = new URL(redirect.url, "https://auth.test");

	expect(url.pathname).toBe("/mcp/authorize");

	return { verifier, oauth_query: url.search.slice(1) };
}

async function ownerRequest(path: string, body: unknown, app = ownerApp(), cookie = fixture.cookie) {
	return app.request(`https://auth.test/owner/${path}`, {
		method: "POST",
		headers: { cookie, "content-type": "application/json", origin: "https://auth.test" },
		body: JSON.stringify(body),
	});
}

async function approve(flow: Awaited<ReturnType<typeof beginFlow>>, profileId: string, approvedScopes = scopes) {
	const response = await ownerRequest("approve", { oauth_query: flow.oauth_query, profileId, scopes: approvedScopes });

	expect(response.status).toBe(200);
	const redirect = await response.json();
	const code = new URL(redirect.url).searchParams.get("code");

	expect(code).toBeTruthy();

	return z.string().min(1).parse(code);
}

async function token(body: Record<string, string>) {
	return auth.handler(
		new Request(`${issuer}/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ client_id: fixture.clientId, resource, ...body }),
		}),
	);
}

async function verifyToken(accessToken: string) {
	const response = await auth.handler(new Request(`${issuer}/jwks`));

	const { payload, protectedHeader } = await jwtVerify(accessToken, createLocalJWKSet(await response.json()), {
		issuer,
		audience: resource,
		algorithms: ["EdDSA"],
		typ: "at+jwt",
	});

	expect(protectedHeader.alg).toBe("EdDSA");

	return payload;
}

test("owner selection survives real consent, code exchange, refresh and stored authority checks", async () => {
	const flow = await beginFlow();
	const prepared = await ownerRequest("prepare", { oauth_query: flow.oauth_query });

	expect(prepared.status).toBe(200);
	expect(await prepared.json()).toEqual({
		clientId: fixture.clientId,
		resource,
		scopes,
		managed: true,
		chatAgents: false,
	});
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const code = await approve(flow, profile.id);

	const response = await token({
		grant_type: "authorization_code",
		code,
		code_verifier: flow.verifier,
		redirect_uri: "https://client.test/callback",
	});

	expect(response.status).toBe(200);
	const tokens = await response.json();
	const claims = await verifyToken(tokens.access_token);
	const [grant] = await db.select().from(s.mcpAgentGrant);

	expect(grant).toMatchObject({ userId: fixture.owner.id, sessionId: fixture.session.id, profileId: profile.id });
	expect(claims).toMatchObject({
		sub: fixture.owner.id,
		sid: fixture.session.id,
		client_id: fixture.clientId,
		mcp_grant: grant?.id,
	});
	expect((await db.select().from(s.oauthConsent))[0]?.referenceId).toBe(grant?.id);
	const refreshed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });

	expect(refreshed.status).toBe(200);
	expect(await verifyToken((await refreshed.json()).access_token)).toMatchObject({
		mcp_grant: grant?.id,
		sid: fixture.session.id,
	});
});

test("real provider signatures survive router entry, login, legal, and onboarding continuations", async () => {
	const flow = await beginFlow();
	expect(new URLSearchParams(flow.oauth_query).getAll("ba_param").length).toBeGreaterThan(1);

	for (const oauth_query of await roundTripMcpOAuthQuery(flow.oauth_query)) {
		expect(oauth_query).toBe(flow.oauth_query);
		const prepared = await ownerRequest("prepare", { oauth_query });
		expect(prepared.status).toBe(200);
		expect(await prepared.json()).toEqual({
			clientId: fixture.clientId,
			resource,
			scopes,
			managed: true,
			chatAgents: false,
		});
	}
});

test("the server-only flow verifier and raw JWT endpoint are unavailable over HTTP", async () => {
	const flow = await beginFlow();

	for (const path of [...HOSTED_OAUTH_DISABLED_PATHS, "/mcp/owner-flow"]) {
		const response = await auth.handler(
			new Request(`${issuer}${path}`, {
				method: path === "/token" ? "GET" : "POST",
				headers: { cookie: fixture.cookie, "content-type": "application/json" },
				body: path === "/token" ? undefined : JSON.stringify({ oauth_query: flow.oauth_query }),
			}),
		);

		expect(response.status).toBe(404);
	}
});

async function approvedTokens(approvedScopes = scopes) {
	const flow = await beginFlow();
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const code = await approve(flow, profile.id, approvedScopes);

	const response = await token({
		grant_type: "authorization_code",
		code,
		code_verifier: flow.verifier,
		redirect_uri: "https://client.test/callback",
	});

	expect(response.status).toBe(200);

	return { flow, profile, tokens: await response.json() };
}

test("scope narrowing preserves the actor choice without granting omitted capabilities", async () => {
	const { flow, profile, tokens } = await approvedTokens(["profile:read"]);
	const claims = await verifyToken(tokens.access_token);
	const request = new Request("https://auth.test/owner/prepare", { headers: { cookie: fixture.cookie } });

	const verified = await auth.api.verifyHostedOwnerFlow({
		request,
		headers: request.headers,
		asResponse: false,
		body: { oauth_query: flow.oauth_query },
	});

	const [grant] = await db.select().from(s.mcpAgentGrant);

	expect(grant?.profileId).toBe(profile.id);
	expect(grant?.authorizationKey).toBe(hostedAuthorizationKey(verified.owner, verified.flow));
	expect(grant?.authorizationKey).toBe(
		hostedAuthorizationKey(verified.owner, { ...verified.flow, scopes: ["profile:read"] }),
	);
	expect(claims.scope).toBe("profile:read");
	expect(tokens.refresh_token).toBeUndefined();
});

test("concurrent same-client flows retain separate owner-selected actors", async () => {
	const flows = await Promise.all([beginFlow(), beginFlow()]);

	const codes = await Promise.all(
		flows.map((flow, index) => {
			const profile = fixture.profiles[index];

			if (!profile) throw new Error("Missing actor fixture");

			return approve(flow, profile.id);
		}),
	);

	const claims = await Promise.all(
		flows.map(async (flow, index) => {
			const response = await token({
				grant_type: "authorization_code",
				code: z.string().parse(codes[index]),
				code_verifier: flow.verifier,
				redirect_uri: "https://client.test/callback",
			});

			expect(response.status).toBe(200);

			return verifyToken((await response.json()).access_token);
		}),
	);

	const grants = await db.select().from(s.mcpAgentGrant);

	expect(grants).toHaveLength(2);
	expect(new Set(grants.map((grant) => grant.authorizationKey)).size).toBe(2);
	expect(claims.map((claim) => grants.find((grant) => grant.id === claim.mcp_grant)?.profileId)).toEqual(
		fixture.profiles.map((profile) => profile.id),
	);
});

test("competing choices for one flow cannot retarget its grant", async () => {
	const flow = await beginFlow();

	const responses = await Promise.all(
		fixture.profiles.map((profile) =>
			ownerRequest("approve", {
				oauth_query: flow.oauth_query,
				profileId: profile.id,
				scopes,
			}),
		),
	);

	expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(1);
});

test("a repeated identical approval is idempotent and its authorization key is immutable", async () => {
	const flow = await beginFlow();
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	await approve(flow, profile.id);
	await approve(flow, profile.id);
	const grants = await db.select().from(s.mcpAgentGrant);

	expect(grants).toHaveLength(1);
	await expect(db.update(s.mcpAgentGrant).set({ authorizationKey: "different-flow" })).rejects.toThrow();
	expect((await db.select().from(s.mcpAgentGrant))[0]?.authorizationKey).toBe(grants[0]?.authorizationKey);
});

test("authorization without optional scope uses the provider's validated client defaults", async () => {
	const flow = await beginFlow(false);
	const prepared = await ownerRequest("prepare", { oauth_query: flow.oauth_query });

	expect(prepared.status).toBe(200);
	expect(await prepared.json()).toMatchObject({ scopes });
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const code = await approve(flow, profile.id);

	const response = await token({
		grant_type: "authorization_code",
		code,
		code_verifier: flow.verifier,
		redirect_uri: "https://client.test/callback",
	});

	expect(response.status).toBe(200);
	expect((await verifyToken((await response.json()).access_token)).scope).toBe(scopes.join(" "));
});

test("overlapping identical approvals cannot duplicate the provider consent after stale reads", async () => {
	const flow = await beginFlow();
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const context = await auth.$context;
	const findOne = context.adapter.findOne.bind(context.adapter);
	let staleReads = 0;
	let releaseReads = () => {};

	const bothRead = new Promise<void>((resolve) => {
		releaseReads = resolve;
	});

	const spy = vi.spyOn(context.adapter, "findOne").mockImplementation(async (params) => {
		const result = await findOne(params);

		if (params.model === "oauthConsent" && result === null) {
			staleReads++;

			if (staleReads === 2) releaseReads();
			await bothRead;
		}

		return result;
	});

	try {
		const codes = await Promise.all([approve(flow, profile.id), approve(flow, profile.id)]);

		expect(staleReads).toBe(2);
		expect(await db.select().from(s.oauthConsent)).toHaveLength(1);
		expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(1);

		for (const code of codes) {
			const response = await token({
				grant_type: "authorization_code",
				code,
				code_verifier: flow.verifier,
				redirect_uri: "https://client.test/callback",
			});

			expect(response.status).toBe(200);
		}
	} finally {
		spy.mockRestore();
	}
});

test("tampered signed flow parameters fail before owner approval is stored", async () => {
	const flow = await beginFlow();
	const tampered = new URLSearchParams(flow.oauth_query);
	tampered.set("code_challenge", randomBytes(32).toString("base64url"));
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const response = await ownerRequest("approve", { oauth_query: tampered.toString(), profileId: profile.id, scopes });

	expect(response.status).toBe(400);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test.each([
	{ requested: ["profile:update"] },
	{ requested: ["profile:read", "profile:read"] },
	{ requested: ["unrecognized:scope"] },
])("owner approval cannot broaden or duplicate requested scopes: %j", async ({ requested }) => {
	const flow = await beginFlow();

	const response = await ownerRequest("approve", {
		oauth_query: flow.oauth_query,
		profileId: fixture.profiles[0]?.id,
		scopes: requested,
	});

	expect(response.status).toBe(400);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("a verified flow still requires the real owner session", async () => {
	const flow = await beginFlow();
	const noCookie = await ownerRequest("prepare", { oauth_query: flow.oauth_query }, ownerApp(), "");

	expect(noCookie.status).toBe(401);
	const another = await seed();
	const wrongOwner = await ownerRequest("prepare", { oauth_query: flow.oauth_query }, ownerApp(), another.cookie);

	expect(wrongOwner.status).toBe(403);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("an authenticated hosted agent cannot approve another owner choice", async () => {
	const { flow, tokens } = await approvedTokens();
	const signed = await verifyToken(tokens.access_token);

	const selectors = z
		.object({
			sub: z.uuid(),
			client_id: z.string(),
			sid: z.uuid(),
			mcp_grant: z.uuid(),
			scope: z.string(),
		})
		.parse(signed);

	const principal = await resolveHostedAgentPrincipal(selectors, resource);

	if (!principal) throw new Error("Missing authenticated agent fixture");

	const response = await ownerRequest(
		"approve",
		{
			oauth_query: flow.oauth_query,
			profileId: fixture.profiles[1]?.id,
			scopes,
		},
		ownerApp(principal.auth.agent, principal.auth.agentSession),
	);

	expect(response.status).toBe(403);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(1);
});

test("provider consent cannot mint a code without an approved actor choice", async () => {
	const flow = await beginFlow();

	const response = await auth.handler(
		new Request(`${issuer}/oauth2/consent`, {
			method: "POST",
			headers: { cookie: fixture.cookie, "content-type": "application/json", origin: "https://auth.test" },
			body: JSON.stringify({ oauth_query: flow.oauth_query, accept: true }),
		}),
	);

	expect(response.status).toBe(403);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("revoked approval blocks refresh and invalidates an already signed principal", async () => {
	const { tokens } = await approvedTokens();
	const signed = await verifyToken(tokens.access_token);
	await db.update(s.mcpAgentGrant).set({ revokedAt: new Date() });
	const response = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });

	expect(response.status).toBe(403);

	const selectors = z
		.object({
			sub: z.uuid(),
			client_id: z.string(),
			sid: z.uuid(),
			mcp_grant: z.uuid(),
			scope: z.string(),
		})
		.parse(signed);

	expect(await resolveHostedAgentPrincipal(selectors, resource)).toBeNull();
});

test("a fresh refresh cannot exceed the current consent scope ceiling", async () => {
	const { tokens } = await approvedTokens();
	await db.update(s.oauthConsent).set({ scopes: ["yello:events"] });
	const response = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });

	expect(response.status).toBe(403);
	expect(await response.json()).toMatchObject({ code: "hosted_token_consent_required" });
});

test("code exchange cannot exceed consent narrowed after the code was issued", async () => {
	const flow = await beginFlow();
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const code = await approve(flow, profile.id);
	await db.update(s.oauthConsent).set({ scopes: ["yello:events"] });

	const response = await token({
		grant_type: "authorization_code",
		code,
		code_verifier: flow.verifier,
		redirect_uri: "https://client.test/callback",
	});

	expect(response.status).toBe(403);
	expect(await response.json()).toMatchObject({ code: "hosted_token_consent_required" });
});

test.each(["pkce", "resource"])("real code exchange rejects the wrong %s binding", async (changed) => {
	const flow = await beginFlow();
	const profile = fixture.profiles[0];

	if (!profile) throw new Error("Missing actor fixture");

	const code = await approve(flow, profile.id);

	const response = await token({
		grant_type: "authorization_code",
		code,
		redirect_uri: "https://client.test/callback",
		code_verifier: changed === "pkce" ? randomBytes(32).toString("base64url") : flow.verifier,
		resource: changed === "resource" ? "https://different.test/mcp" : resource,
	});

	expect(response.status).toBe(changed === "pkce" ? 401 : 400);
	expect((await response.json()).access_token).toBeUndefined();
});

test("owner approval applies the provider's origin protection on server API calls", async () => {
	const flow = await beginFlow();

	const response = await ownerApp().request("https://auth.test/owner/approve", {
		method: "POST",
		headers: { cookie: fixture.cookie, "content-type": "application/json", origin: "https://untrusted.test" },
		body: JSON.stringify({ oauth_query: flow.oauth_query, profileId: fixture.profiles[0]?.id, scopes }),
	});

	expect(response.status).toBe(403);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

async function revokeAuthority(kind: string) {
	if (kind === "runtime") await db.update(s.agentAuth).set({ status: "revoked" });
	else if (kind === "host") await db.update(s.agentHost).set({ status: "revoked" });
	else if (kind === "owner") await db.update(s.user).set({ banned: true });
	else if (kind === "client") await db.update(s.oauthClient).set({ disabled: true });
	else if (kind === "resource") await db.update(s.oauthResource).set({ disabled: true });
	else if (kind === "consent") await db.delete(s.oauthConsent);
	else throw new Error("Unknown test revocation");
}

test.each(["runtime", "host", "owner", "client", "resource"])(
	"owner approval rechecks current %s authority",
	async (kind) => {
		const flow = await beginFlow();
		await revokeAuthority(kind);

		const response = await ownerRequest("approve", {
			oauth_query: flow.oauth_query,
			profileId: fixture.profiles[0]?.id,
			scopes,
		});

		expect(response.status).toBe(403);
		expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
	},
);

test.each(["runtime", "host", "owner", "consent"])(
	"a code minted before %s revocation cannot issue a hosted token afterwards",
	async (kind) => {
		const flow = await beginFlow();
		const profile = fixture.profiles[0];

		if (!profile) throw new Error("Missing actor fixture");

		const code = await approve(flow, profile.id);
		await revokeAuthority(kind);

		const response = await token({
			grant_type: "authorization_code",
			code,
			code_verifier: flow.verifier,
			redirect_uri: "https://client.test/callback",
		});

		expect(response.status).toBe(403);
		expect((await response.json()).access_token).toBeUndefined();
	},
);

test("discovery excludes DCR and machine grants and client CRUD stays denied", async () => {
	const metadata = await auth.handler(
		new Request("https://auth.test/.well-known/oauth-authorization-server/api/auth"),
	);

	const discovery = await metadata.json();

	expect(discovery.client_id_metadata_document_supported).toBe(true);
	expect(discovery.registration_endpoint).toBeUndefined();
	expect(discovery.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
	expect(discovery.token_endpoint_auth_methods_supported).toContain("none");
	expect(discovery.token_endpoint_auth_methods_supported).toContain("private_key_jwt");

	const create = await auth.handler(
		new Request(`${issuer}/oauth2/create-client`, {
			method: "POST",
			headers: { cookie: fixture.cookie, "content-type": "application/json", origin: "https://auth.test" },
			body: JSON.stringify({ redirect_uris: ["https://client.test/callback"], token_endpoint_auth_method: "none" }),
		}),
	);

	expect(create.status).toBe(401);
});

test("the composition refuses to initialize with an exposed raw-token endpoint", async () => {
	const unsafe = betterAuth({
		baseURL: "https://auth.test",
		secret: "synthetic-unsafe-composition-test-secret-at-least-32-characters",
		database: drizzleAdapter(db, { provider: "pg", schema: s }),
		plugins: [
			...createHostedOAuthPlugins({
				issuer,
				resource,
				loginPage: "/login",
				ownerApprovalPage: "/mcp/authorize",
				consentPage: "/mcp/consent",
			}),
		],
	});

	await expect(unsafe.$context).rejects.toThrow("requires a disabled raw-token endpoint");
});

test("owner denial returns the provider's registered redirect without creating authority", async () => {
	const flow = await beginFlow();
	const response = await ownerRequest("deny", { oauth_query: flow.oauth_query });

	expect(response.status).toBe(200);
	const result = await response.json();
	const redirect = new URL(result.url);

	expect(redirect.origin + redirect.pathname).toBe("https://client.test/callback");
	expect(redirect.searchParams.get("error")).toBe("access_denied");
	expect(redirect.searchParams.get("code")).toBeNull();
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
	expect(await db.select().from(s.oauthConsent)).toHaveLength(0);
});

test("the owner cannot select another person's actor", async () => {
	const flow = await beginFlow();
	const other = await seed();

	const response = await ownerRequest("approve", {
		oauth_query: flow.oauth_query,
		profileId: other.profiles[0]?.id,
		scopes,
	});

	expect(response.status).toBe(404);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("missing origin cannot approve a cookie-authenticated owner choice", async () => {
	const flow = await beginFlow();

	const response = await ownerApp().request("https://auth.test/owner/approve", {
		method: "POST",
		headers: { cookie: fixture.cookie, "content-type": "application/json" },
		body: JSON.stringify({ oauth_query: flow.oauth_query, profileId: fixture.profiles[0]?.id, scopes }),
	});

	expect(response.status).toBe(403);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("probe credential retries apply the configured password without changing account identity", async () => {
	const password = "rotated-synthetic-probe-password-123";
	const [before] = await db.select().from(s.account).where(eq(s.account.userId, fixture.owner.id));
	await db.transaction((tx) => ensureHostProbeCredential(tx, fixture.owner.id, password));
	await db.transaction((tx) => ensureHostProbeCredential(tx, fixture.owner.id, password));
	const [after] = await db.select().from(s.account).where(eq(s.account.userId, fixture.owner.id));
	expect(after?.id).toBe(before?.id);
	expect(await db.select().from(s.account)).toHaveLength(1);

	for (const [candidate, status] of [
		["synthetic-only-password-123", 401],
		[password, 200],
	] as const) {
		const response = await auth.handler(
			new Request(`${issuer}/sign-in/email`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: "https://auth.test" },
				body: JSON.stringify({ email: fixture.owner.email, password: candidate }),
			}),
		);

		expect(response.status).toBe(status);
	}
});

test("probe credential seeding rejects a foreign account binding without modifying its password", async () => {
	const originalOwner = fixture.owner.id;
	const other = await seed();
	await db.update(s.account).set({ userId: other.owner.id }).where(eq(s.account.accountId, originalOwner));
	const [before] = await db.select().from(s.account).where(eq(s.account.accountId, originalOwner));
	await expect(
		db.transaction((tx) => ensureHostProbeCredential(tx, originalOwner, "synthetic-probe-password-123")),
	).rejects.toThrow("Synthetic credential belongs to another actor");
	const [after] = await db.select().from(s.account).where(eq(s.account.accountId, originalOwner));
	expect(after?.password).toBe(before?.password);
	expect(after?.userId).toBe(other.owner.id);
});

test("the isolated probe actor survives concurrent seed retries without granting capabilities before OAuth consent", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	await db.delete(s.agentProfile).where(eq(s.agentProfile.userId, fixture.owner.id));
	await db.delete(s.agentHost).where(eq(s.agentHost.userId, fixture.owner.id));

	const profiles = await Promise.all(
		[1, 2].map(() => db.transaction((tx) => ensureHostProbeActor(tx, fixture.owner.id, resource))),
	);

	expect(profiles[0]).toBe(profiles[1]);
	const [managed] = await db.select().from(s.mcpManagedRuntime);
	expect(managed?.profileId).toBe(profiles[0]);
	expect(await db.select().from(s.agentProfile)).toHaveLength(1);
	expect(await db.select().from(s.agentCapabilityGrant)).toHaveLength(0);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);

	const requested = [...scopes, "events:subscribe"];
	await db.update(s.oauthClient).set({ scopes: requested }).where(eq(s.oauthClient.clientId, fixture.clientId));
	const flow = await beginFlow(true, requested);

	const response = await ownerRequest(
		"approve",
		{ oauth_query: flow.oauth_query, profileId: profiles[0], scopes: requested },
		ownerApp(null, null, false),
	);

	expect(response.status).toBe(200);
	expect((await db.select().from(s.agentCapabilityGrant)).map((grant) => grant.capability).sort()).toEqual([
		"events:subscribe",
		"profile:read",
	]);
	expect((await db.select().from(s.mcpManagedRuntime))[0]?.keys).toBe(managed?.keys);
});

test("probe seed refuses to replace a revoked actor", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	await db.delete(s.agentProfile).where(eq(s.agentProfile.userId, fixture.owner.id));
	await db.delete(s.agentHost).where(eq(s.agentHost.userId, fixture.owner.id));
	const profileId = await db.transaction((tx) => ensureHostProbeActor(tx, fixture.owner.id, resource));
	const [managed] = await db.select().from(s.mcpManagedRuntime);
	await db
		.update(s.agentAuth)
		.set({ status: "revoked" })
		.where(eq(s.agentAuth.id, z.string().parse(managed?.runtimeId)));
	await expect(db.transaction((tx) => ensureHostProbeActor(tx, fixture.owner.id, resource))).rejects.toThrow(
		"Synthetic probe actor changed; inspect before replacing it",
	);
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(0);
	expect((await db.select().from(s.agentProfile))[0]?.id).toBe(profileId);
});

test("a cloud-only owner creates one private persistent identity through real consent and retains it through refresh and reconnect", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	await db.delete(s.agentProfile).where(eq(s.agentProfile.userId, fixture.owner.id));
	await db.delete(s.agentHost).where(eq(s.agentHost.userId, fixture.owner.id));
	const flow = await beginFlow();
	const body = { oauth_query: flow.oauth_query, createCloudAgent: { name: "Cloud research" }, scopes };
	const response = await ownerRequest("approve", body);
	expect(response.status).toBe(200);
	const code = new URL((await response.json()).url).searchParams.get("code");

	const tokensResponse = await token({
		grant_type: "authorization_code",
		code: z.string().parse(code),
		code_verifier: flow.verifier,
		redirect_uri: "https://client.test/callback",
	});

	expect(tokensResponse.status).toBe(200);
	const tokens = await tokensResponse.json();
	const [managed] = await db.select().from(s.mcpManagedRuntime);
	expect(managed).toBeDefined();
	const [profile] = await db.select().from(s.agentProfile);
	expect(profile).toMatchObject({
		id: managed?.profileId,
		name: "Cloud research",
		visibility: "private",
		kind: "persistent",
		organizationId: null,
	});
	expect(Username.parse(profile?.username)).toBe(profile?.username);
	const keys = JSON.parse(await decryptSecret(z.string().parse(managed?.keys)));
	expect(keys.host.kty).toBe("OKP");
	expect(keys.agent.d).toBeTruthy();
	expect(managed?.keys).not.toContain(keys.agent.d);
	const grants = await db.select().from(s.agentCapabilityGrant);
	expect(grants.map((grant) => grant.capability)).toEqual(["profile:read"]);
	const refreshed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
	expect(refreshed.status).toBe(200);
	const claims = await verifyToken((await refreshed.json()).access_token);

	const principal = await resolveHostedAgentPrincipal(
		z
			.object({ sub: z.string(), client_id: z.string(), sid: z.string(), mcp_grant: z.string(), scope: z.string() })
			.parse(claims),
		resource,
	);

	expect(principal?.auth.agent.id).toBe(profile?.id);
	const reconnect = await beginFlow();
	await approve(reconnect, z.string().parse(profile?.id));
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(1);
	expect(await db.select().from(s.agentProfile)).toHaveLength(1);
});

test("repeated cloud approval is idempotent and cannot retarget an existing actor choice", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	const flow = await beginFlow();
	const body = { oauth_query: flow.oauth_query, createCloudAgent: { name: "Cloud research" }, scopes };
	const responses = await Promise.all([ownerRequest("approve", body), ownerRequest("approve", body)]);
	expect(responses.map((response) => response.status)).toEqual([200, 200]);
	expect(await db.select().from(s.oauthConsent)).toHaveLength(1);
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(1);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(1);
	expect(
		(await ownerRequest("approve", { oauth_query: flow.oauth_query, profileId: fixture.profiles[0]?.id, scopes }))
			.status,
	).toBe(409);
});

test("new cloud consent grants only approved capabilities and renews sharing without extending duplicate approvals", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	const initialScopes = [...scopes, "profile:publish"];
	await db
		.update(s.oauthClient)
		.set({ scopes: [...initialScopes, "chats:send", "profile:share"] })
		.where(eq(s.oauthClient.clientId, fixture.clientId));
	const initial = await beginFlow(true, initialScopes);
	expect(
		(
			await ownerRequest("approve", {
				oauth_query: initial.oauth_query,
				createCloudAgent: { name: "Cloud research" },
				scopes: initialScopes,
			})
		).status,
	).toBe(200);
	const [managed] = await db.select().from(s.mcpManagedRuntime);
	const runtimeId = z.string().parse(managed?.runtimeId);
	const profileId = z.string().parse(managed?.profileId);
	const expired = new Date(Date.now() - 60_000);
	await db
		.update(s.agentCapabilityGrant)
		.set({ expiresAt: expired })
		.where(eq(s.agentCapabilityGrant.agentId, runtimeId));
	const requested = [...initialScopes, "chats:send", "profile:share"];
	const approved = [...initialScopes, "chats:send"];
	const reconnect = await beginFlow(true, requested);
	await approve(reconnect, profileId, approved);

	const grants = (await db.select().from(s.agentCapabilityGrant)).filter(
		(grant) => grant.agentId === runtimeId && grant.status === "active",
	);

	expect(grants.map((grant) => grant.capability).sort()).toEqual(["chats:send", "profile:publish", "profile:read"]);
	const publish = grants.find((grant) => grant.capability === "profile:publish");
	expect(publish?.expiresAt?.getTime()).toBeGreaterThan(Date.now());

	const [consent] = (await db.select().from(s.mcpAgentGrant)).filter(
		(grant) => grant.profileId === profileId && grant.approvedScopes.includes("chats:send"),
	);

	const principal = await resolveHostedAgentPrincipal(
		{
			sub: fixture.owner.id,
			client_id: fixture.clientId,
			sid: fixture.session.id,
			mcp_grant: z.string().parse(consent?.id),
			scope: approved.join(" "),
		},
		resource,
	);

	expect(principal?.auth.agentSession.agent.capabilityGrants.map((grant) => grant.capability).sort()).toEqual([
		"chats:send",
		"profile:publish",
		"profile:read",
	]);
	const snapshot = JSON.stringify(await db.select().from(s.agentCapabilityGrant));
	await approve(reconnect, profileId, approved);
	expect(JSON.stringify(await db.select().from(s.agentCapabilityGrant))).toBe(snapshot);
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(1);
});

test("consent for a native profile cannot create runtime capability grants", async () => {
	const approved = [...scopes, "chats:send"];
	await db.update(s.oauthClient).set({ scopes: approved }).where(eq(s.oauthClient.clientId, fixture.clientId));
	const flow = await beginFlow(true, approved);
	await approve(flow, z.string().parse(fixture.profiles[0]?.id), approved);
	expect((await db.select().from(s.agentCapabilityGrant)).map((grant) => grant.capability)).toEqual([
		"profile:read",
		"profile:read",
	]);
});

test("invalid or denied cloud consent cannot provision identity or signing material", async () => {
	const flow = await beginFlow();
	const body = { oauth_query: flow.oauth_query, createCloudAgent: { name: "Cloud research" }, scopes };
	expect((await ownerRequest("approve", { ...body, profileId: fixture.profiles[0]?.id })).status).toBe(400);
	expect((await ownerRequest("approve", { ...body, scopes: [...scopes, "chats:send"] })).status).toBe(400);
	expect((await ownerRequest("deny", { oauth_query: flow.oauth_query })).status).toBe(200);
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(0);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
});

test("cloud creation is unavailable without managed routing while existing native selection works", async () => {
	const flow = await beginFlow();
	const app = ownerApp(null, null, false);
	const prepared = await ownerRequest("prepare", { oauth_query: flow.oauth_query }, app);
	expect(prepared.status).toBe(200);
	expect(await prepared.json()).toMatchObject({ managed: false });

	const response = await ownerRequest(
		"approve",
		{
			oauth_query: flow.oauth_query,
			createCloudAgent: { name: "Unavailable cloud" },
			scopes,
		},
		app,
	);

	expect(response.status).toBe(403);
	expect(await response.json()).toEqual({ error: "hosted_cloud_unavailable" });
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(0);
	expect(await db.select().from(s.mcpAgentGrant)).toHaveLength(0);
	expect(
		(
			await ownerRequest(
				"approve",
				{
					oauth_query: flow.oauth_query,
					profileId: fixture.profiles[0]?.id,
					scopes,
				},
				app,
			)
		).status,
	).toBe(200);
});

test("cloud revocation removes signing material and invalidates issued principals", async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	const flow = await beginFlow();

	const response = await ownerRequest("approve", {
		oauth_query: flow.oauth_query,
		createCloudAgent: { name: "Cloud research" },
		scopes,
	});

	expect(response.status).toBe(200);
	const [managed] = await db.select().from(s.mcpManagedRuntime);
	const runtimeId = z.string().parse(managed?.runtimeId);
	await db.update(s.agentAuth).set({ status: "revoked" }).where(eq(s.agentAuth.id, runtimeId));
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(0);
	const { applyAgentProfileLifecycle } = await import("@server/features/agents/agent-profile-lifecycle");
	await applyAgentProfileLifecycle({ type: "agent.revoked", agentId: runtimeId });
	expect(await db.select().from(s.mcpManagedRuntime)).toHaveLength(0);

	const [profile] = await db
		.select()
		.from(s.agentProfile)
		.where(eq(s.agentProfile.id, z.string().parse(managed?.profileId)));

	expect(profile?.agentAuthId).toBeNull();
	expect(profile?.kind).toBe("persistent");
});
