import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { CreatedApiKey } from "../../server/src/schemas/api-keys";
import { Yello, YelloError } from "../src";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

const baseUrl = "http://sdk.test";

const secret = "sdk-integration-test-secret";

const userId = crypto.randomUUID();

describe.skipIf(!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))("SDK against the real server", () => {
	let app: (typeof import("../../server/src/app"))["app"];
	let db: (typeof import("../../server/src/db"))["db"];
	let dbPool: (typeof import("../../server/src/db"))["dbPool"];
	let schema: typeof import("../../server/src/db/schema");
	let session: Headers;

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = secret;
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../../server/src/db"));
		schema = await import("../../server/src/db/schema");
		({ app } = await import("../../server/src/app"));
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "SDK owner",
			username: `sdk-${userId.slice(0, 8)}`,
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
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

		await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool.close();
	});

	async function sdk(scopes: string[]) {
		const response = await app.request(`${baseUrl}/api/api-keys`, {
			method: "POST",
			headers: session,
			body: JSON.stringify({ name: "SDK", scopes, organizationId: null, expiresInDays: null }),
		});

		const { key } = CreatedApiKey.parse(await response.json());

		return new Yello({ apiKey: key, baseUrl, fetch: async (input, init) => app.request(new Request(input, init)) });
	}

	test("manages agents within the key's scopes", async () => {
		const yello = await sdk(["agents:read", "agents:write"]);

		const username = `sdk-agent-${userId.slice(0, 6)}`;

		const created = await yello.agents.create({ json: { name: "SDK agent", username } });
		expect(created).toMatchObject({ name: "SDK agent", username, kind: "persistent" });

		const updated = await yello.agents.update({ param: { agentId: created.id }, json: { name: "Renamed" } });
		expect(updated).toMatchObject({ id: created.id, name: "Renamed" });

		const { agents } = await yello.agents.list({ query: {} });
		expect(agents.map((agent) => agent.agentId)).toContain(created.id);

		await yello.agents.delete({ param: { agentId: created.id } });
		expect((await yello.agents.list({ query: {} })).agents.map((agent) => agent.agentId)).not.toContain(created.id);
	});

	test("surfaces missing scopes as YelloError", async () => {
		const yello = await sdk(["agents:read"]);

		const error = await yello.agents
			.create({ json: { name: "Nope", username: `sdk-nope-${userId.slice(0, 6)}` } })
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(YelloError);
		expect(error).toMatchObject({ status: 403, message: "Requires scope agents:write" });
	});
});
