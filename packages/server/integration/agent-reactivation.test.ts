import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeypair, type Keypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://agent-reactivation.test";

const issuer = `${baseUrl}/api/auth`;

const authSecret = "agent-reactivation-integration-test-secret";

const userId = crypto.randomUUID();

const hostId = crypto.randomUUID();

/**
 * Agent Auth expires a runtime after agentSessionTTL and reactivates it
 * transparently on its next request. Reactivation must not rebuild the
 * runtime's grants: rebuilding them from the host's default capabilities
 * deleted every grant whenever that budget was empty, and widened a runtime
 * narrowed through `yello agent login --capability` up to the full budget.
 */
describe("reactivation preserves approved grants", () => {
	let auth: (typeof import("../src/features/auth/auth"))["auth"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");
	let capabilities: readonly string[];
	let hostKeypair: Keypair;

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = authSecret;
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ auth } = await import("../src/features/auth/auth"));
		({ DEFAULT_AGENT_CAPABILITIES: capabilities } = await import("../src/protocol/capabilities"));
		hostKeypair = await generateKeypair();
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Reactivation owner",
			username: `reactivation-${userId.slice(0, 8)}`,
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Reactivation host",
			userId,
			publicKey: JSON.stringify(hostKeypair.publicKey),
			kid: hostKeypair.publicKey.kid,
			// The budget a human authorized through POST /host/create.
			defaultCapabilities: JSON.stringify([...capabilities]),
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
	});

	beforeEach(async () => {
		// Each test registers its own runtime. Clearing them isolates the tests, and
		// the grant rows go with them through the cascade.
		await db.delete(schema.agentAuth).where(eq(schema.agentAuth.hostId, hostId));
		await db
			.update(schema.agentHost)
			.set({
				status: "active",
				userId,
				defaultCapabilities: JSON.stringify([...capabilities]),
				registrationRequiresApproval: false,
			})
			.where(eq(schema.agentHost.id, hostId));
	});

	afterAll(async () => {
		if (!db) return;

		await db.delete(schema.agentHost).where(eq(schema.agentHost.id, hostId));
		await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool.close();
	});

	/** Register through the real endpoint so grants are created the way production creates them. */
	async function register(requested: readonly string[]) {
		const agentKeypair = await generateKeypair();

		const hostJwt = await signHostJWT({
			hostKeypair,
			agentPublicKey: agentKeypair.publicKey,
			audience: issuer,
			hostName: "Reactivation host",
		});

		const response = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({
					name: "Reactivation runtime",
					mode: "delegated",
					host_name: "Reactivation host",
					capabilities: [...requested],
				}),
			}),
		);

		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");

		return { agentId: body.agent_id as string, agentKeypair };
	}

	async function activeGrants(agentId: string) {
		const now = new Date();

		const grants = await db
			.select({
				capability: schema.agentCapabilityGrant.capability,
				status: schema.agentCapabilityGrant.status,
				expiresAt: schema.agentCapabilityGrant.expiresAt,
			})
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		return grants
			.filter((grant) => grant.status === "active" && (!grant.expiresAt || grant.expiresAt > now))
			.map((grant) => grant.capability)
			.sort();
	}

	/** Mark a legacy runtime expired, then request so transparent reactivation runs. */
	async function expireThenRequest(agentId: string, agentKeypair: Keypair, capability: string) {
		await db
			.update(schema.agentAuth)
			.set({ status: "expired", expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(schema.agentAuth.id, agentId));

		const agentJwt = await signAgentJWT({
			agentKeypair,
			agentId,
			audience: issuer,
			capabilities: [capability],
		});

		const response = await auth.handler(
			new Request(`${issuer}/agent/session`, {
				method: "GET",
				headers: { authorization: `Bearer ${agentJwt}`, accept: "application/json" },
			}),
		);

		return response;
	}

	/**
	 * Expire the runtime, then call the explicit host-JWT reactivation route.
	 * That route returns early on an active runtime, so the status moves too;
	 * the transparent path accepts the expired status too.
	 */
	async function expireThenReactivate(agentId: string) {
		await db
			.update(schema.agentAuth)
			.set({ status: "expired", expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(schema.agentAuth.id, agentId));

		const hostJwt = await signHostJWT({ hostKeypair, audience: issuer, hostName: "Reactivation host" });

		return auth.handler(
			new Request(`${issuer}/agent/reactivate`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({ agent_id: agentId }),
			}),
		);
	}

	test("an emptied host budget no longer deletes a live runtime's grants", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());

		// Legacy hosts may already have an empty budget. Reactivation must not
		// rebuild grants from it.
		await db.update(schema.agentHost).set({ defaultCapabilities: "[]" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());
	}, 30_000);

	test("a runtime expired when its session ended reactivates on the resumed session's first request", async () => {
		const { agentId, agentKeypair } = await register(capabilities);
		// POST /api/agents/self/expire sets only the status; these runtimes carry no expiry timestamp.
		await db.update(schema.agentAuth).set({ status: "expired" }).where(eq(schema.agentAuth.id, agentId));

		const agentJwt = await signAgentJWT({ agentKeypair, agentId, audience: issuer, capabilities: ["profile:read"] });

		const response = await auth.handler(
			new Request(`${issuer}/agent/session`, {
				method: "GET",
				headers: { authorization: `Bearer ${agentJwt}`, accept: "application/json" },
			}),
		);

		expect(response.status).toBe(200);
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: agentId } } })).toMatchObject({
			status: "active",
		});
		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());
	}, 30_000);

	test("closing registration keeps the host budget for existing runtimes", async () => {
		const narrowed = ["profile:read"];
		const { agentId, agentKeypair } = await register(narrowed);
		await db
			.update(schema.agentHost)
			.set({ registrationRequiresApproval: true })
			.where(eq(schema.agentHost.id, hostId));

		const secondKeypair = await generateKeypair();

		const hostJwt = await signHostJWT({
			hostKeypair,
			agentPublicKey: secondKeypair.publicKey,
			audience: issuer,
			hostName: "Reactivation host",
		});

		const registration = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({
					name: "Second runtime",
					mode: "delegated",
					capabilities: ["profile:read"],
				}),
			}),
		);

		const registrationBody = await registration.json();

		expect(registration.status, JSON.stringify(registrationBody)).toBe(200);
		expect(registrationBody.status).toBe("pending");
		expect(registrationBody.agent_capability_grants).toMatchObject([
			{ capability: "profile:read", status: "pending" },
		]);

		const agentJwt = await signAgentJWT({
			agentKeypair,
			agentId,
			audience: issuer,
			capabilities: ["profile:read"],
		});

		const escalation = await auth.handler(
			new Request(`${issuer}/agent/request-capability`, {
				method: "POST",
				headers: { authorization: `Bearer ${agentJwt}`, "content-type": "application/json" },
				body: JSON.stringify({ capabilities: ["chats:list"] }),
			}),
		);

		const escalationBody = await escalation.json();

		expect(escalation.status, JSON.stringify(escalationBody)).toBe(200);
		expect(escalationBody.status).toBe("active");
		expect(await activeGrants(agentId)).toEqual(["chats:list", "profile:read"]);

		const token = crypto.randomUUID();
		const now = new Date();

		await db.insert(schema.session).values({
			token,
			userId,
			createdAt: now,
			updatedAt: now,
			expiresAt: new Date(now.getTime() + 60_000),
		});

		const hostAuthorization = await auth.handler(
			new Request(`${issuer}/host/create`, {
				method: "POST",
				headers: {
					cookie: `better-auth.session_token=${token}.${await makeSignature(token, authSecret)}`,
					origin: baseUrl,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: "Reactivation host",
					public_key: hostKeypair.publicKey,
					default_capabilities: [...capabilities],
				}),
			}),
		);

		const hostBody = await hostAuthorization.json();

		expect(hostAuthorization.status, JSON.stringify(hostBody)).toBe(200);
		expect(
			await db.query.agentHost.findFirst({
				where: { id: { eq: hostId } },
				columns: { registrationRequiresApproval: true },
			}),
		).toMatchObject({ registrationRequiresApproval: false });

		const reauthorized = await register(["profile:read"]);

		expect(await activeGrants(reauthorized.agentId)).toEqual(["profile:read"]);
	}, 30_000);

	test("reactivation does not widen a runtime narrowed through --capability", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId, agentKeypair } = await register(narrowed);

		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());

		const response = await expireThenRequest(agentId, agentKeypair, "chats:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());
	}, 30_000);

	test("a revoked grant stays revoked across reactivation", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		await db
			.update(schema.agentCapabilityGrant)
			.set({ status: "revoked", updatedAt: new Date() })
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([]);
	}, 30_000);

	test("the explicit reactivate route keeps the grants of a linked host's runtime", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId } = await register(narrowed);

		await db.update(schema.agentHost).set({ defaultCapabilities: "[]" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenReactivate(agentId);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");
		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());
	}, 30_000);

	// Unreachable while the plugin runs delegated-only, but it pins the branch:
	// an approval screen lists the host budget, so approving must activate that
	// budget rather than silently restoring whatever the runtime held before.
	test("an unlinked host rewrites grants to the budget it asks approval for", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId } = await register(narrowed);

		await db.update(schema.agentHost).set({ userId: null }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenReactivate(agentId);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("pending");

		const pending = await db
			.select({ capability: schema.agentCapabilityGrant.capability, status: schema.agentCapabilityGrant.status })
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		expect(await activeGrants(agentId)).toEqual([]);
		expect(pending.map((grant) => grant.capability).sort()).toEqual([...capabilities].sort());
		expect(pending.every((grant) => grant.status === "pending")).toBe(true);
	}, 30_000);

	test("a revoked host still blocks reactivation", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		await db.update(schema.agentHost).set({ status: "revoked" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		// transparentReactivation refuses, so the runtime stays expired.
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "agent_expired" });
	}, 30_000);
});
