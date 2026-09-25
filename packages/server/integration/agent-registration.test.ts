import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeypair, signHostJWT } from "@auth/agent";
import { count, eq } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://agent-registration.test";

const issuer = `${baseUrl}/api/auth`;

const ownerId = crypto.randomUUID();

describe("registration through the real auth handler and PostgreSQL adapter", () => {
	let auth: (typeof import("../src/features/auth/auth"))["auth"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = "registration-integration-test-secret";
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ auth } = await import("../src/features/auth/auth"));
	});

	async function cleanup() {
		if (db) await db.delete(schema.user).where(eq(schema.user.id, ownerId));
	}

	beforeEach(cleanup);
	afterEach(cleanup);
	afterAll(async () => {
		await cleanup();
		await dbPool?.close();
	});

	test("registers past Agent Auth's default limit of 25 live runtimes", async () => {
		const now = new Date();
		const hostKeypair = await generateKeypair();
		const agentKeypair = await generateKeypair();
		const fixtureKeypair = await generateKeypair();
		await db.insert(schema.user).values({
			id: ownerId,
			name: "Registration test",
			email: `${ownerId}@example.test`,
			createdAt: now,
			updatedAt: now,
		});

		const [host] = await db
			.insert(schema.agentHost)
			.values({
				userId: ownerId,
				name: "Registration test",
				publicKey: JSON.stringify(hostKeypair.publicKey),
				kid: hostKeypair.publicKey.kid,
				defaultCapabilities: JSON.stringify(["profile:read"]),
				status: "active",
				createdAt: now,
				updatedAt: now,
			})
			.returning();

		await db.insert(schema.agentAuth).values(
			Array.from({ length: 30 }, () => ({
				name: "Live runtime fixture",
				userId: ownerId,
				hostId: host!.id,
				publicKey: JSON.stringify(fixtureKeypair.publicKey),
				status: "active",
				expiresAt: null,
				createdAt: now,
				updatedAt: now,
			})),
		);
		const hostJwt = await signHostJWT({ hostKeypair, agentPublicKey: agentKeypair.publicKey, audience: issuer });

		const response = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({ name: "Registration", mode: "delegated", capabilities: ["profile:read"] }),
			}),
		);

		const body = await response.json();
		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body).toMatchObject({ status: "active", agent_id: expect.any(String) });

		const [live] = await db
			.select({ value: count() })
			.from(schema.agentAuth)
			.where(eq(schema.agentAuth.userId, ownerId));

		expect(Number(live?.value)).toBe(31);
	}, 30_000);
});
