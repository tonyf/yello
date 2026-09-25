import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://api-keys.test";

const secret = "api-keys-integration-test-secret";

const userId = crypto.randomUUID();

const organizationId = crypto.randomUUID();

describe("user API keys through the real auth provider and PostgreSQL adapter", () => {
	let app: (typeof import("../src/app"))["app"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");
	let routeScopes: (typeof import("../src/features/auth/api-key-scopes"))["API_KEY_ROUTE_SCOPES"];
	let session: Headers;

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = secret;
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ app } = await import("../src/app"));
		({ API_KEY_ROUTE_SCOPES: routeScopes } = await import("../src/features/auth/api-key-scopes"));
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Key owner",
			username: `keys-${userId.slice(0, 8)}`,
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.organization).values({
			id: organizationId,
			name: "Key org",
			slug: `key-org-${organizationId.slice(0, 8)}`,
			createdAt: now,
		});
		await db.insert(schema.member).values({ organizationId, userId, role: "owner", createdAt: now });
		const token = crypto.randomUUID();
		await db
			.insert(schema.session)
			.values({ token, userId, createdAt: now, updatedAt: now, expiresAt: new Date(Date.now() + 3600_000) });
		session = new Headers({
			cookie: `better-auth.session_token=${token}.${await makeSignature(token, secret)}`,
			origin: baseUrl,
			"content-type": "application/json",
		});
	});

	afterAll(async () => {
		if (!db) return;

		await db.delete(schema.organization).where(eq(schema.organization.id, organizationId));
		await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool.close();
	});

	const call = (path: string, init: RequestInit = {}) => app.request(`${baseUrl}${path}`, init);

	const withKey = (key: string, init: RequestInit = {}) => ({ ...init, headers: { "x-api-key": key } });

	async function createKey(body: object) {
		const response = await call("/api/api-keys", { method: "POST", headers: session, body: JSON.stringify(body) });
		expect(response.status).toBe(201);

		return (await response.json()) as { id: string; key: string; start: string };
	}

	test("every scoped route pattern exists", () => {
		const routes = new Set(app.routes.map((route) => `${route.method} ${route.path}`));

		expect([...routeScopes.keys()].filter((route) => !routes.has(route))).toEqual([]);
	});

	test("a scoped key acts as its owner only on granted owner endpoints", async () => {
		const { key, start } = await createKey({
			name: "CI",
			scopes: ["agents:read"],
			organizationId: null,
			expiresInDays: null,
		});

		expect(key.startsWith("yello_")).toBe(true);
		expect(key.startsWith(start)).toBe(true);
		expect(start.length).toBeGreaterThan("yello_".length);

		expect((await call("/api/agents", withKey(key))).status).toBe(200);
		expect((await call("/api/agents", withKey(key, { method: "HEAD" }))).status).toBe(200);
		expect((await call("/api/agents/self", withKey(key, { method: "HEAD" }))).status).toBe(403);
		expect(await (await call("/api/agents", withKey(key, { method: "POST" }))).json()).toEqual({
			error: "Requires scope agents:write",
		});

		for (const path of ["/api/agents/self", "/api/api-keys", "/api/billing/status", "/api/setup"])
			expect((await call(path, withKey(key))).status).toBe(403);

		const authSession = await call("/api/auth/get-session", withKey(key));
		expect(await authSession.json()).toBeNull();

		const stored = await db.query.apikey.findFirst({ where: { referenceId: { eq: userId } } });
		expect(stored?.key).not.toBe(key);
		expect(stored?.lastRequest).not.toBeNull();
	});

	test("an all-scope key is refused by every unlisted API route", async () => {
		const { key } = await createKey({
			name: "Everything",
			scopes: [...(await import("../src/protocol/api-keys")).API_KEY_SCOPES],
			organizationId: null,
			expiresInDays: null,
		});

		const unlisted = new Set(
			app.routes
				.filter(
					(route) =>
						route.method !== "ALL" &&
						route.path.startsWith("/api/") &&
						!routeScopes.has(`${route.method} ${route.path}`),
				)
				.map((route) => `${route.method} ${route.path}`),
		);

		// These never check credentials, so a key changes nothing there.
		const credentialFree = ["GET /api/ready", "GET /api/search", "GET /api/search.data"];

		const allowed: string[] = [];

		for (const route of unlisted) {
			if (credentialFree.includes(route) || route.includes("/username-reservations")) continue;
			const [method = "GET", path = ""] = route.split(" ");
			const url = path.replaceAll(/:[A-Za-z]+/g, crypto.randomUUID()).replaceAll("*", "x");
			const response = await call(url, withKey(key, { method }));

			if (response.status !== 403) allowed.push(`${route} -> ${response.status}`);
		}

		expect(allowed).toEqual([]);
	});

	test("key names follow the plugin's length limit", async () => {
		const response = await call("/api/api-keys", {
			method: "POST",
			headers: session,
			body: JSON.stringify({
				name: "n".repeat(33),
				scopes: ["agents:read"],
				organizationId: null,
				expiresInDays: null,
			}),
		});

		expect(response.status).toBe(400);
		await createKey({ name: "n".repeat(32), scopes: ["agents:read"], organizationId: null, expiresInDays: null });
	});

	test("Better Auth's own key endpoints are closed", async () => {
		const response = await call("/api/auth/api-key/create", {
			method: "POST",
			headers: session,
			body: JSON.stringify({ name: "bypass" }),
		});

		expect(response.status).toBe(404);

		// The plugin registers verify as server-only, so it has no HTTP route to disable.
		const verify = await call("/api/auth/api-key/verify", {
			method: "POST",
			headers: session,
			body: JSON.stringify({ key: `yello_${"a".repeat(64)}` }),
		});

		expect(verify.status).toBe(404);
	});

	test("an org-pinned key runs in its organization until the owner leaves", async () => {
		const outsider = await call("/api/api-keys", {
			method: "POST",
			headers: session,
			body: JSON.stringify({
				name: "Elsewhere",
				scopes: ["agents:read"],
				organizationId: crypto.randomUUID(),
				expiresInDays: 30,
			}),
		});

		expect(outsider.status).toBe(404);

		const { key } = await createKey({ name: "Org", scopes: ["agents:read"], organizationId, expiresInDays: 30 });
		expect((await call("/api/agents", withKey(key))).status).toBe(200);

		await db
			.delete(schema.member)
			.where(and(eq(schema.member.organizationId, organizationId), eq(schema.member.userId, userId)));
		expect((await call("/api/agents", withKey(key))).status).toBe(401);
	});

	test("owners list keys without secrets and revoke them", async () => {
		const { id, key } = await createKey({
			name: "Revocable",
			scopes: ["agents:read", "chats:read"],
			organizationId: null,
			expiresInDays: 7,
		});

		const listed = (await (await call("/api/api-keys", { headers: session })).json()) as {
			keys: Record<string, unknown>[];
		};

		const summary = listed.keys.find((entry) => entry.id === id);
		expect(summary).toMatchObject({ name: "Revocable", scopes: ["agents:read", "chats:read"], organizationId: null });
		expect(summary?.expiresAt).not.toBeNull();
		expect(JSON.stringify(listed)).not.toContain(key);

		expect((await call(`/api/api-keys/${id}`, { method: "DELETE", headers: session })).status).toBe(204);
		expect((await call("/api/agents", withKey(key))).status).toBe(401);
		expect((await call(`/api/api-keys/${id}`, { method: "DELETE", headers: session })).status).toBe(404);
	});
});
