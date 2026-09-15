import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeypair, signHostJWT } from "@auth/agent";
import { count, inArray } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://agent-registration.test";

const issuer = `${baseUrl}/api/auth`;

const quotaOwners = [crypto.randomUUID(), crypto.randomUUID()];

describe("registration quota through the real auth handler and PostgreSQL adapter", () => {
	let auth: (typeof import("../src/features/auth/auth"))["auth"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = "registration-quota-integration-test-secret";
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ auth } = await import("../src/features/auth/auth"));
	});

	async function cleanup() {
		if (db) await db.delete(schema.user).where(inArray(schema.user.id, quotaOwners));
	}

	beforeEach(cleanup);
	afterEach(cleanup);
	afterAll(async () => {
		await cleanup();
		await dbPool?.close();
	});

	async function registrationRowCounts() {
		const [agents, grants, approvals] = await Promise.all([
			db.select({ value: count() }).from(schema.agentAuth),
			db.select({ value: count() }).from(schema.agentCapabilityGrant),
			db.select({ value: count() }).from(schema.approvalRequest),
		]);

		return {
			agents: Number(agents[0]?.value),
			grants: Number(grants[0]?.value),
			approvals: Number(approvals[0]?.value),
		};
	}

	test.each([
		{ live: 24, expiring: false, expected: 200 },
		{ live: 24, expiring: true, expected: 200 },
		{ live: 25, expiring: false, expected: 400 },
		{ live: 25, expiring: true, expected: 400 },
	])(
		"counts only the owner's live runtimes at registration: %j",
		async ({ live, expiring, expected }) => {
			const now = new Date();
			const past = new Date(now.getTime() - 60_000);
			const future = new Date(now.getTime() + 60_000);
			const hostKeypair = await generateKeypair();
			const agentKeypair = await generateKeypair();
			const fixtureKeypair = await generateKeypair();
			await db.insert(schema.user).values(
				quotaOwners.map((id) => ({
					id,
					name: "Registration quota test",
					email: `${id}@example.test`,
					createdAt: now,
					updatedAt: now,
				})),
			);

			const hosts = await db
				.insert(schema.agentHost)
				.values(
					quotaOwners.map((userId) => ({
						userId,
						name: "Registration quota test",
						publicKey: JSON.stringify(hostKeypair.publicKey),
						kid: userId === quotaOwners[0] ? hostKeypair.publicKey.kid : crypto.randomUUID(),
						defaultCapabilities: JSON.stringify(["profile:read"]),
						status: "active",
						createdAt: now,
						updatedAt: now,
					})),
				)
				.returning();

			const runtime = (owner: number, status: string, expiresAt: Date | null) => ({
				name: "Quota fixture",
				userId: quotaOwners[owner],
				hostId: hosts[owner]!.id,
				publicKey: JSON.stringify(fixtureKeypair.publicKey),
				status,
				expiresAt,
				createdAt: now,
				updatedAt: now,
			});

			await db
				.insert(schema.agentAuth)
				.values([
					...Array.from({ length: live }, () => runtime(0, "active", expiring ? future : null)),
					...Array.from({ length: 25 }, () => runtime(0, "active", past)),
					...Array.from({ length: 25 }, () => runtime(0, "revoked", null)),
					...Array.from({ length: 25 }, () => runtime(1, "active", future)),
				]);
			const before = await registrationRowCounts();
			const hostJwt = await signHostJWT({ hostKeypair, agentPublicKey: agentKeypair.publicKey, audience: issuer });

			const response = await auth.handler(
				new Request(`${issuer}/agent/register`, {
					method: "POST",
					headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
					body: JSON.stringify({ name: "Quota registration", mode: "delegated", capabilities: ["profile:read"] }),
				}),
			);

			const body = await response.json();
			expect(response.status, JSON.stringify(body)).toBe(expected);
			const after = await registrationRowCounts();

			if (expected === 200) {
				expect(body).toMatchObject({ status: "active", agent_id: expect.any(String) });
				expect(after.agents).toBe(before.agents + 1);
			} else {
				expect(body).toMatchObject({ error: "agent_limit_reached" });
				expect(after).toEqual(before);
			}
		},
		30_000,
	);
});
