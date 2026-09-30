import { readdir, readFile } from "node:fs/promises";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { mcp } from "@better-auth/mcp";
import { PGlite } from "@electric-sql/pglite";
import { relations } from "@server/db/relations";
import * as schema from "@server/db/schema";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";

const client = new PGlite();

const db = drizzle({ client, relations });

const resource = "https://yello.test/mcp";

function createAuth() {
	return betterAuth({
		baseURL: "https://auth.test",
		secret: "synthetic-storage-test-secret-at-least-32-characters",
		database: drizzleAdapter(db, { provider: "pg", schema }),
		advanced: { database: { generateId: () => crypto.randomUUID() } },
		disabledPaths: ["/token"],
		plugins: [
			jwt(),
			mcp({
				resource,
				loginPage: "/login",
				consentPage: "/mcp/consent",
				scopes: ["yello:read"],
				grantTypes: ["authorization_code", "refresh_token"],
			}),
		],
	});
}

let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	auth = createAuth();
	await auth.$context;
}, 30_000);

afterAll(() => client.close());

async function fixture() {
	const { adapter } = await auth.$context;
	const now = new Date();
	const expiresAt = new Date(now.getTime() + 300_000);
	const ownerId = crypto.randomUUID();
	const sessionId = crypto.randomUUID();
	const clientId = `https://client.test/${crypto.randomUUID()}/client.json`;
	await db
		.insert(schema.user)
		.values({ id: ownerId, name: "Owner", email: `${ownerId}@example.test`, createdAt: now, updatedAt: now });
	await db.insert(schema.session).values({
		id: sessionId,
		userId: ownerId,
		token: crypto.randomUUID(),
		expiresAt,
		createdAt: now,
		updatedAt: now,
	});
	await adapter.create({
		model: "oauthClient",
		data: {
			clientId,
			userId: ownerId,
			redirectUris: ["https://client.test/callback"],
			scopes: ["yello:read"],
			requirePKCE: true,
			metadata: { fixture: true },
		},
	});

	return { adapter, ownerId, sessionId, clientId, now, expiresAt };
}

test("real provider discovery and signing-key generation use the migrated Drizzle models", async () => {
	const response = await auth.handler(new Request("https://auth.test/.well-known/oauth-protected-resource"));
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ resource });
	const resources = await db.select().from(schema.oauthResource);
	expect(resources).toEqual([expect.objectContaining({ identifier: resource, disabled: false })]);

	const keys = await auth.handler(new Request("https://auth.test/api/auth/jwks"));
	expect(keys.status).toBe(200);
	expect((await keys.json()).keys).toHaveLength(1);
	expect(await db.select().from(schema.jwks)).toHaveLength(1);
});

test("the provider adapter preserves principal, resource, expiry, revocation, arrays, and JSON fields", async () => {
	const { adapter, ownerId, sessionId, clientId, now, expiresAt } = await fixture();
	const scopes = ["yello:read"];

	const refresh = await adapter.create<{ id: string }>({
		model: "oauthRefreshToken",
		data: {
			token: crypto.randomUUID(),
			clientId,
			userId: ownerId,
			sessionId,
			resources: [resource],
			scopes,
			createdAt: now,
			expiresAt,
		},
	});

	const access = await adapter.create<{ id: string }>({
		model: "oauthAccessToken",
		data: {
			token: crypto.randomUUID(),
			clientId,
			userId: ownerId,
			sessionId,
			resources: [resource],
			scopes,
			refreshId: refresh.id,
			createdAt: now,
			expiresAt,
		},
	});

	await adapter.update({
		model: "oauthAccessToken",
		where: [{ field: "id", value: access.id }],
		update: { revoked: now },
	});
	const stored = await adapter.findOne({ model: "oauthAccessToken", where: [{ field: "id", value: access.id }] });
	expect(stored).toMatchObject({
		userId: ownerId,
		clientId,
		sessionId,
		refreshId: refresh.id,
		resources: [resource],
		scopes,
		expiresAt,
		revoked: now,
	});
	expect(
		await adapter.findOne({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] }),
	).toMatchObject({
		userId: ownerId,
		requirePKCE: true,
		redirectUris: ["https://client.test/callback"],
		metadata: { fixture: true },
	});

	await db.delete(schema.session).where(eq(schema.session.id, sessionId));
	expect(
		await adapter.findOne({ model: "oauthAccessToken", where: [{ field: "id", value: access.id }] }),
	).toMatchObject({ sessionId: null, userId: ownerId });
	await db.delete(schema.user).where(eq(schema.user.id, ownerId));
	expect(await adapter.findOne({ model: "oauthAccessToken", where: [{ field: "id", value: access.id }] })).toBeNull();
	expect(
		await adapter.findOne({ model: "oauthRefreshToken", where: [{ field: "id", value: refresh.id }] }),
	).toBeNull();
});

test("client removal cascades consent and resource links without deleting another owner's grant", async () => {
	const a = await fixture();
	const b = await fixture();

	for (const { adapter, ownerId, clientId, now } of [a, b]) {
		await adapter.create({
			model: "oauthConsent",
			data: {
				clientId,
				userId: ownerId,
				scopes: ["yello:read"],
				resources: [resource],
				createdAt: now,
				updatedAt: now,
			},
		});
		await adapter.create({ model: "oauthClientResource", data: { clientId, resourceId: resource, createdAt: now } });
	}

	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.clientId, a.clientId));
	expect(await db.select().from(schema.oauthConsent).where(eq(schema.oauthConsent.clientId, a.clientId))).toHaveLength(
		0,
	);
	expect(
		await db.select().from(schema.oauthClientResource).where(eq(schema.oauthClientResource.clientId, a.clientId)),
	).toHaveLength(0);
	expect(await db.select().from(schema.oauthConsent).where(eq(schema.oauthConsent.clientId, b.clientId))).toEqual([
		expect.objectContaining({ userId: b.ownerId }),
	]);
});

test("non-UUID assertion IDs retain durable replay uniqueness and expiry", async () => {
	const { adapter } = await auth.$context;
	const id = "synthetic-client-assertion-replay-id";
	const expiresAt = new Date(Date.now() + 300_000);
	const create = () => adapter.create({ model: "oauthClientAssertion", data: { id, expiresAt }, forceAllowId: true });
	await create();
	expect(await adapter.findOne({ model: "oauthClientAssertion", where: [{ field: "id", value: id }] })).toMatchObject({
		id,
		expiresAt,
	});
	await expect(create()).rejects.toThrow();
});

test("concurrent client/resource links retain the provider's composite uniqueness", async () => {
	const { adapter, clientId, now } = await fixture();

	const link = () =>
		adapter.create({ model: "oauthClientResource", data: { clientId, resourceId: resource, createdAt: now } });

	const results = await Promise.allSettled([link(), link()]);
	expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
	expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
	expect(
		await db.select().from(schema.oauthClientResource).where(eq(schema.oauthClientResource.clientId, clientId)),
	).toHaveLength(1);
});
