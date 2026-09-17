import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeSignature } from "better-auth/crypto";
import { eq, inArray } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://agent-approval.test";

const secret = "agent-approval-integration-test-secret";

const userId = crypto.randomUUID();

const hostId = crypto.randomUUID();

const userCode = "ABCD-1234";

const runtimeIds: string[] = [];

describe("device approval through the real auth provider and PostgreSQL adapter", () => {
	let auth: (typeof import("../src/features/auth/auth"))["auth"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");
	let bind: (typeof import("../src/features/agents/agent-runtime-binding"))["bindPersistentAgentRuntime"];
	let activate: (typeof import("../src/features/agents/agent-runtime-binding"))["activateEphemeralAgentRuntime"];

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = secret;
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ auth } = await import("../src/features/auth/auth"));
		({ bindPersistentAgentRuntime: bind, activateEphemeralAgentRuntime: activate } =
			await import("../src/features/agents/agent-runtime-binding"));
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Approval owner",
			username: `approval-${userId.slice(0, 8)}`,
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Approval host",
			userId,
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
	});

	afterAll(async () => {
		if (!db) return;

		if (runtimeIds.length) await db.delete(schema.agentAuth).where(inArray(schema.agentAuth.id, runtimeIds));
		await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool.close();
	});

	async function sessionHeaders(ageSeconds: number) {
		const now = new Date();
		const token = crypto.randomUUID();
		await db.insert(schema.session).values({
			token,
			userId,
			createdAt: new Date(Date.now() - ageSeconds * 1000),
			updatedAt: now,
			expiresAt: new Date(Date.now() + 3600_000),
		});

		return new Headers({
			cookie: `better-auth.session_token=${token}.${await makeSignature(token, secret)}`,
			origin: baseUrl,
			"content-type": "application/json",
		});
	}

	async function insertRuntime(status: "pending" | "active") {
		const id = crypto.randomUUID();
		runtimeIds.push(id);
		const now = new Date();
		await db.insert(schema.agentAuth).values({
			id,
			name: "Approval runtime",
			hostId,
			status,
			userId: status === "active" ? userId : null,
			mode: "delegated",
			publicKey: "test-key",
			createdAt: now,
			updatedAt: now,
		});

		return id;
	}

	async function fixture(sessionAgeSeconds: number) {
		const now = new Date();
		const headers = await sessionHeaders(sessionAgeSeconds);
		const agentId = await insertRuntime("pending");
		const oldRuntimeId = await insertRuntime("active");
		await db.insert(schema.agentCapabilityGrant).values({
			agentId,
			capability: "profile:read",
			status: "pending",
			createdAt: now,
			updatedAt: now,
		});
		const username = `binding-${agentId.slice(0, 8)}`;

		const [profile] = await db
			.insert(schema.agentProfile)
			.values({
				name: "Public persistent profile",
				username,
				userId,
				kind: "persistent",
				visibility: "public",
				agentAuthId: oldRuntimeId,
				createdAt: now,
				updatedAt: now,
			})
			.returning();

		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userCode))).toString(
			"base64url",
		);

		const [approval] = await db
			.insert(schema.approvalRequest)
			.values({
				agentId,
				method: "device_authorization",
				status: "pending",
				userCodeHash: hash,
				bindingMessage: `Bind this runtime to persistent profile "approval-${userId.slice(0, 8)}/${username}".`,
				interval: 5,
				expiresAt: new Date(Date.now() + 300_000),
				createdAt: now,
				updatedAt: now,
			})
			.returning();

		if (!profile || !approval) throw new Error("Approval fixtures were not created");

		return { headers, agentId, userCode, userId, targetAgentId: profile.id, approvalId: approval.id, oldRuntimeId };
	}

	async function expectFreshSessionRequired(response: Response) {
		const body = await response.json();
		expect(response.status, JSON.stringify(body)).toBe(403);
		expect(body).toMatchObject({ error: "fresh_session_required", max_age: 300, session_age: expect.any(Number) });
	}

	test("binds a public persistent profile after a fresh approval and permits an idempotent retry", async () => {
		const input = await fixture(0);
		const result = await bind(input);
		expect(result.ok, !result.ok ? await result.response.text() : "").toBe(true);
		expect(await bind(input)).toMatchObject({ ok: true, profile: { agentAuthId: input.agentId } });
		expect(await db.query.agentProfile.findFirst({ where: { id: { eq: input.targetAgentId } } })).toMatchObject({
			agentAuthId: input.agentId,
			visibility: "public",
			kind: "persistent",
		});
	});

	test("returns HTTP 403 from the auth endpoint for an older signed-in session", async () => {
		const input = await fixture(600);

		const response = await auth.handler(
			new Request(`${baseUrl}/api/auth/agent/approve-capability`, {
				method: "POST",
				headers: input.headers,
				body: JSON.stringify({ approval_id: input.approvalId, user_code: userCode, action: "approve" }),
			}),
		);

		await expectFreshSessionRequired(response);
	});

	test("preserves the public binding on stale approval and completes the same request after reauthentication", async () => {
		const input = await fixture(600);
		const rejected = await bind(input);

		if (rejected.ok) throw new Error("A stale session approved the runtime");
		await expectFreshSessionRequired(rejected.response);
		expect(await db.query.approvalRequest.findFirst({ where: { id: { eq: input.approvalId } } })).toMatchObject({
			status: "pending",
		});
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: input.agentId } } })).toMatchObject({
			status: "pending",
			userId: null,
		});
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: input.oldRuntimeId } } })).toMatchObject({
			status: "active",
		});
		expect(await db.query.agentProfile.findFirst({ where: { id: { eq: input.targetAgentId } } })).toMatchObject({
			agentAuthId: input.oldRuntimeId,
			visibility: "public",
		});

		const result = await bind({ ...input, headers: await sessionHeaders(0) });
		expect(result.ok, !result.ok ? await result.response.text() : "").toBe(true);
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: input.agentId } } })).toMatchObject({
			status: "active",
			userId,
		});
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: input.oldRuntimeId } } })).toMatchObject({
			status: "revoked",
		});
		expect(await db.query.agentProfile.findFirst({ where: { id: { eq: input.targetAgentId } } })).toMatchObject({
			agentAuthId: input.agentId,
			visibility: "public",
			kind: "persistent",
		});
	});

	test("preserves the same rejection for ephemeral activation and creates no profile", async () => {
		const input = await fixture(600);

		const result = await activate({
			...input,
			username: `ephemeral-${input.agentId.slice(0, 8)}`,
			organizationId: null,
			isPublic: false,
		});

		if (result.ok) throw new Error("A stale session activated the runtime");
		await expectFreshSessionRequired(result.response);
		expect(await db.query.agentProfile.findFirst({ where: { agentAuthId: { eq: input.agentId } } })).toBeUndefined();
	});
});
