import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
	approveCapability: vi.fn(),
	revokeAgent: vi.fn(),
}));

vi.mock("@server/features/auth/auth", () => ({
	auth: {
		api: {
			approveCapability: authMocks.approveCapability,
			revokeAgent: authMocks.revokeAgent,
		},
	},
}));

const testDatabaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;
const enabled = Boolean(testDatabaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/));
if (process.env.AGENT_BIND_REQUIRE_DATABASE === "1" && !enabled) {
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target a dedicated database named yello_agent_bind_test");
}

describe.skipIf(!enabled)("agent binding PostgreSQL invariant", () => {
	let db: typeof import("@server/db")["db"];
	let dbPool: typeof import("@server/db")["dbPool"];
	let schema: typeof import("@server/db/schema");
	let bindPersistentAgentRuntime: typeof import("./agent-runtime-binding")["bindPersistentAgentRuntime"];
	let approvalBarrier: (() => Promise<void>) | null = null;

	const userId = "10000000-0000-4000-8000-000000000001";
	const hostId = "10000000-0000-4000-8000-000000000002";
	const profileId = "10000000-0000-4000-8000-000000000003";
	const oldRuntimeId = "10000000-0000-4000-8000-000000000004";
	const runtimeAId = "10000000-0000-4000-8000-000000000005";
	const runtimeBId = "10000000-0000-4000-8000-000000000006";
	const approvalAId = "10000000-0000-4000-8000-000000000007";
	const approvalBId = "10000000-0000-4000-8000-000000000008";

	beforeAll(async () => {
		if (!testDatabaseUrl) return;
		process.env.DATABASE_URL = testDatabaseUrl;
		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		({ bindPersistentAgentRuntime } = await import("./agent-runtime-binding"));
	}, 30_000);

	beforeEach(async () => {
		vi.resetAllMocks();
		approvalBarrier = null;
		await db.delete(schema.approvalRequest);
		await db.delete(schema.agentProfile);
		await db.delete(schema.agentCapabilityGrant);
		await db.delete(schema.agentAuth);
		await db.delete(schema.agentHost);
		await db.delete(schema.user);

		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Binding test owner",
			username: "owner",
			email: "agent-binding-test@yello.test",
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Binding test host",
			userId,
			status: "active",
			createdAt: now,
			updatedAt: now,
		});

		authMocks.approveCapability.mockImplementation(async (input: { body: { approval_id?: string } }) => {
			await approvalBarrier?.();
			const approval = await db.query.approvalRequest.findFirst({
				where: { id: { eq: input.body.approval_id } },
			});
			if (!approval?.agentId) return Response.json({ error: "approval_not_found" }, { status: 404 });

			await db
				.update(schema.approvalRequest)
				.set({ status: "approved", updatedAt: new Date() })
				.where(eq(schema.approvalRequest.id, approval.id));
			await db
				.update(schema.agentAuth)
				.set({ status: "active", userId, updatedAt: new Date() })
				.where(eq(schema.agentAuth.id, approval.agentId));
			return Response.json({ status: "approved", agentId: approval.agentId });
		});
		authMocks.revokeAgent.mockImplementation(async (input: { body: { agent_id?: string } }) => {
			if (!input.body.agent_id) return Response.json({ error: "agent_not_found" }, { status: 404 });
			await db
				.update(schema.agentAuth)
				.set({ status: "revoked", updatedAt: new Date() })
				.where(eq(schema.agentAuth.id, input.body.agent_id));
			return Response.json({ status: "revoked" });
		});
	}, 30_000);

	afterAll(async () => {
		if (!enabled || !db) return;
		await db.delete(schema.approvalRequest);
		await db.delete(schema.agentProfile);
		await db.delete(schema.agentCapabilityGrant);
		await db.delete(schema.agentAuth);
		await db.delete(schema.agentHost);
		await db.delete(schema.user);
		await dbPool.close();
	}, 30_000);

	async function insertRuntime(id: string, status: "pending" | "active", approvalId?: string) {
		const now = new Date();
		await db.insert(schema.agentAuth).values({
			id,
			name: `Runtime ${id.slice(-2)}`,
			userId: status === "active" ? userId : null,
			hostId,
			status,
			mode: "delegated",
			publicKey: `public-key-${id}`,
			createdAt: now,
			updatedAt: now,
		});
		if (!approvalId) return;
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ABCD-1234"));

		await db.insert(schema.approvalRequest).values({
			id: approvalId,
			method: "device_authorization",
			agentId: id,
			status: "pending",
			userCodeHash: Buffer.from(digest).toString("base64url"),
			bindingMessage: 'Bind this runtime to persistent profile "owner/persistent-agent".',
			interval: 5,
			expiresAt: new Date(Date.now() + 60_000),
			createdAt: now,
			updatedAt: now,
		});
	}

	function bind(agentId: string) {
		return bindPersistentAgentRuntime({
			targetAgentId: profileId,
			agentId,
			userCode: "ABCD-1234",
			userId,
			owner: "owner",
			headers: new Headers(),
		});
	}

	it("allows only one concurrent runtime to replace a profile", async () => {
		const now = new Date();
		await insertRuntime(oldRuntimeId, "active");
		await insertRuntime(runtimeAId, "pending", approvalAId);
		await insertRuntime(runtimeBId, "pending", approvalBId);
		await db.insert(schema.agentProfile).values({
			id: profileId,
			name: "Persistent agent",
			username: "persistent-agent",
			visibility: "private",
			kind: "persistent",
			userId,
			agentAuthId: oldRuntimeId,
			createdAt: now,
			updatedAt: now,
		});

		let arrivals = 0;
		let release: (() => void) | undefined;
		const ready = new Promise<void>((resolve) => {
			release = resolve;
		});
		approvalBarrier = async () => {
			arrivals += 1;
			if (arrivals === 2) release?.();
			await ready;
		};

		const results = await Promise.all([bind(runtimeAId), bind(runtimeBId)]);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.filter((result) => !result.ok)).toHaveLength(1);
		expect(authMocks.revokeAgent).toHaveBeenCalledTimes(1);

		const stored = await db.query.agentProfile.findFirst({ where: { id: { eq: profileId } } });
		expect([runtimeAId, runtimeBId]).toContain(stored?.agentAuthId);
	}, 30_000);
});
