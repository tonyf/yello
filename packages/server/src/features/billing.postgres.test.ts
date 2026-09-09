import type { AuthType } from "@server/features/auth/middleware";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ check: vi.fn(), getOrCreate: vi.fn(), update: vi.fn(), options: vi.fn() }));
vi.mock("autumn-js", async (original) => ({
	...(await original<typeof import("autumn-js")>()),
	Autumn: class {
		constructor(options: unknown) {
			provider.options(options);
		}
		check = provider.check;
		customers = { getOrCreate: provider.getOrCreate };
		balances = { update: provider.update };
	},
}));
vi.mock("@server/db", async () => {
	const { Pool } = await import("pg");
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const pool = new Pool({ connectionString: process.env.AGENT_BIND_TEST_DATABASE_URL });
	return {
		db: drizzle({ client: pool, relations: mergeRelationDefinitions(authRelations, relations) }),
		dbPool: { close: () => pool.end() },
	};
});
vi.mock("@server/features/avatars/service", () => ({ deleteManagedAvatar: vi.fn() }));
vi.mock("@server/infra/s2", () => ({ deleteChatStreams: vi.fn() }));
vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));
vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

const testUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;
const enabled = Boolean(testUrl?.match(/\/yello_agent_bind_test(?:\?|$)/));
if (process.env.AGENT_BIND_REQUIRE_DATABASE === "1" && !enabled)
	throw new Error("Use a dedicated yello_agent_bind_test database");

describe.skipIf(!enabled)("public profile quota with PostgreSQL and real routes", () => {
	let db: typeof import("@server/db")["db"];
	let dbPool: typeof import("@server/db")["dbPool"];
	let schema: typeof import("@server/db/schema");
	let agents: typeof import("@server/api/agents")["default"];
	let billingApi: typeof import("@server/api/billing")["default"];
	let billing: typeof import("./billing");
	let management: typeof import("./agents/owned-agent-management");
	const owner = "10000000-0000-4000-8000-000000000001";
	const other = "10000000-0000-4000-8000-000000000002";
	const org = "20000000-0000-4000-8000-000000000001";
	const scope = { userId: owner, organizationId: null };
	const host = "quota-test-host";
	let sequence = 0;
	beforeAll(async () => {
		process.env.DATABASE_URL = testUrl;
		vi.stubEnv("AUTUMN_SECRET_KEY", "test-key-never-sent");
		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		({ default: agents } = await import("@server/api/agents"));
		({ default: billingApi } = await import("@server/api/billing"));
		billing = await import("./billing");
		management = await import("./agents/owned-agent-management");
	});
	beforeEach(async () => {
		// Drain previous best-effort syncs before resetting fixtures.
		await billing.syncPublicAgentUsage(scope);
		await billing.syncPublicAgentUsage({ userId: owner, organizationId: org });
		provider.check.mockReset().mockImplementation(async ({ customerId }) => ({
			customerId,
			allowed: true,
			balance: { featureId: "agents", granted: 1, unlimited: false, remaining: 0, usage: 99 },
		}));
		provider.getOrCreate.mockReset().mockImplementation(async ({ customerId }) => ({ id: customerId }));
		provider.update.mockReset().mockResolvedValue({ success: true });
		vi.stubEnv("AUTUMN_SECRET_KEY", "test-key-never-sent");
		await db.delete(schema.user);
		await db.delete(schema.organization);
		const now = new Date();
		await db.insert(schema.user).values(
			[owner, other].map((id) => ({
				id,
				name: "Quota owner",
				email: `${id}@example.test`,
				createdAt: now,
				updatedAt: now,
			})),
		);
		await db.insert(schema.organization).values({ id: org, name: "Quota org", slug: "quota-org", createdAt: now });
		await db.insert(schema.member).values({ userId: owner, organizationId: org, createdAt: now });
		await db
			.insert(schema.agentHost)
			.values({ id: host, userId: owner, status: "active", createdAt: now, updatedAt: now });
	});
	afterAll(async () => {
		await billing.syncPublicAgentUsage(scope);
		await billing.syncPublicAgentUsage({ userId: owner, organizationId: org });
		await db.delete(schema.user);
		await db.delete(schema.organization);
		await dbPool.close();
		vi.unstubAllEnvs();
	});
	async function profile(values: Partial<typeof schema.agentProfile.$inferInsert> = {}) {
		const [p] = await db
			.insert(schema.agentProfile)
			.values({
				name: "Profile",
				username: `quota-${++sequence}`,
				userId: owner,
				kind: "persistent",
				createdAt: new Date(),
				updatedAt: new Date(),
				...values,
			})
			.returning();
		if (!p) throw new Error("Missing fixture");
		return p;
	}
	async function runtime(status = "active", expiresAt: Date | null = null) {
		const [r] = await db
			.insert(schema.agentAuth)
			.values({
				id: crypto.randomUUID(),
				name: "Runtime",
				userId: owner,
				hostId: host,
				status,
				expiresAt,
				publicKey: "test",
				createdAt: new Date(),
				updatedAt: new Date(),
			})
			.returning();
		if (!r) throw new Error("Missing runtime");
		return r;
	}
	function request(
		path: string,
		method = "GET",
		body?: unknown,
		organizationId: string | null = null,
		runtimeId?: string,
	) {
		return new Hono<{ Variables: AuthType }>()
			.use("*", async (c, next) => {
				c.set("user", { id: owner, name: "Owner", email: "owner@example.test" });
				c.set("agent", null);
				c.set(
					"agentSession",
					runtimeId
						? ({
								userId: owner,
								user: { id: owner, name: "Owner", email: "owner@example.test" },
								agent: {
									id: runtimeId,
									capabilityGrants: [
										{ capability: "profile:publish", status: "active" },
										{ capability: "profile:update", status: "active" },
									],
								},
							} as NonNullable<AuthType["agentSession"]>)
						: null,
				);
				c.set("activeOrganizationId", organizationId);
				await next();
			})
			.route("/agents", agents)
			.route("/billing", billingApi)
			.request(path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
	}
	it("disables SDK fail-open and bounds provider requests", () => {
		expect(provider.options).toHaveBeenCalledWith(
			expect.objectContaining({ failOpen: false, timeoutMs: 5000, retryConfig: { strategy: "none" } }),
		);
	});
	it("initializes the customer and uses granted, ignoring stale remote usage", async () => {
		expect(
			(await request("/agents", "POST", { name: "First", username: "first", visibility: "public" })).status,
		).toBe(201);
		expect(provider.getOrCreate).toHaveBeenCalledWith({ customerId: owner }, expect.any(Object));
		expect(provider.getOrCreate.mock.invocationCallOrder[0]).toBeLessThan(
			provider.check.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
		);
		expect(provider.check).toHaveBeenCalledWith(
			{ customerId: owner, featureId: "agents", requiredBalance: 0 },
			expect.any(Object),
		);
		expect(
			(await request("/agents", "POST", { name: "Second", username: "second", visibility: "public" })).status,
		).toBe(403);
	});
	it("serializes concurrent create and publication of different profiles into one free slot", async () => {
		const p = await profile();
		const results = await Promise.all([
			request("/agents", "POST", { name: "New", username: "new", visibility: "public" }),
			request(`/agents/${p.id}`, "PATCH", { visibility: "public" }),
		]);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		expect(results.filter((r) => r.status === 403)).toHaveLength(1);
		expect(await billing.countPublicAgents(scope)).toBe(1);
	});
	it("allows unlimited public profiles", async () => {
		provider.check.mockResolvedValue({
			customerId: owner,
			allowed: true,
			balance: { featureId: "agents", granted: 0, unlimited: true },
		});
		const result = await Promise.all(
			[1, 2, 3].map((i) =>
				request("/agents", "POST", { name: "Public", username: `unlimited-${i}`, visibility: "public" }),
			),
		);
		expect(result.map((r) => r.status)).toEqual([201, 201, 201]);
	});
	it("allows private creation and over-limit metadata/kind edits without quota checks", async () => {
		const r = await runtime();
		const p = await profile({ visibility: "public", agentAuthId: r.id });
		await profile({ visibility: "public" });
		provider.check.mockRejectedValue(new Error("outage"));
		expect((await request("/agents", "POST", { name: "Private", username: "private" })).status).toBe(201);
		expect(
			(await request(`/agents/${p.id}`, "PATCH", { name: "Renamed", kind: "ephemeral", visibility: "public" }))
				.status,
		).toBe(200);
		expect(provider.check).not.toHaveBeenCalled();
	});
	it("fails closed for outages and denied entitlements but allows deletion and unpublication", async () => {
		const p = await profile({ visibility: "public" });
		const q = await profile();
		provider.check.mockRejectedValue(new Error("outage"));
		expect((await request(`/agents/${q.id}`, "PATCH", { visibility: "public" })).status).toBe(503);
		expect((await request(`/agents/${p.id}`, "PATCH", { visibility: "private" })).status).toBe(200);
		provider.check.mockResolvedValue({
			customerId: owner,
			allowed: false,
			balance: { featureId: "agents", unlimited: true, granted: 100 },
		});
		expect((await request(`/agents/${q.id}`, "PATCH", { visibility: "public" })).status).toBe(403);
		expect((await request(`/agents/${p.id}`, "DELETE")).status).toBe(200);
	});
	it("counts persistent identities without runtimes and only live ephemeral public profiles", async () => {
		await profile({ visibility: "public" });
		await profile();
		await profile({ visibility: "organization", organizationId: org });
		for (const r of [await runtime(), await runtime("revoked"), await runtime("active", new Date(Date.now() - 1000))])
			await profile({ visibility: "public", kind: "ephemeral", agentAuthId: r.id });
		await profile({ visibility: "public", kind: "ephemeral" });
		await profile({ visibility: "public", userId: other });
		expect(await billing.countPublicAgents(scope)).toBe(2);
	});
	it("charges destination scope on public moves and releases the source", async () => {
		const p = await profile({ visibility: "public", organizationId: org });
		const q = await profile({ visibility: "public" });
		await expect(management.updateOwnedAgent(p.id, owner, { organizationId: null })).rejects.toMatchObject({
			status: 403,
		});
		await management.deleteOwnedAgent(q.id, owner);
		await management.updateOwnedAgent(p.id, owner, { organizationId: null });
		expect(await billing.countPublicAgents(scope)).toBe(1);
		expect(await billing.countPublicAgents({ userId: owner, organizationId: org })).toBe(0);
	});
	async function approvedPublication(runtimeId: string) {
		const profile = await db.query.agentProfile.findFirst({ where: { agentAuthId: { eq: runtimeId } } });
		if (!profile) throw new Error("Missing publication profile");
		const { startPublication, decidePublication } = await import("./agents/publication-approval");
		const approval = await startPublication({ profileId: profile.id, runtimeId, userId: owner });
		if (approval.alreadyPublic) throw new Error("Fixture profile must be private");
		await decidePublication(approval.requestId, approval.userCode, owner, "approve");
		return { requestId: approval.requestId };
	}

	it("uses the same quota for runtime publication and does not charge repeated publication", async () => {
		const r = await runtime();
		const p = await profile({ agentAuthId: r.id });
		const existing = await profile({ visibility: "public" });
		const approval = await approvedPublication(r.id);
		expect((await request("/agents/self/publication", "PUT", approval, null, r.id)).status).toBe(403);
		await management.deleteOwnedAgent(existing.id, owner);
		expect((await request("/agents/self/publication", "PUT", approval, null, r.id)).status).toBe(200);
		provider.check.mockClear();
		expect((await request("/agents/self/publication", "PUT", approval, null, r.id)).status).toBe(200);
		expect(provider.check).not.toHaveBeenCalled();
		expect((await request("/agents/self/publication", "DELETE", undefined, null, r.id)).status).toBe(200);
		expect(await billing.countPublicAgents(scope)).toBe(0);
		expect(p.id).toBeTruthy();
	});
	it("reports the database count during outage and revalidates active organization membership", async () => {
		await profile({ visibility: "public" });
		provider.check.mockRejectedValue(new Error("outage"));
		const response = await request("/billing/status");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			configured: true,
			available: false,
			customerId: owner,
			organizationMembers: null,
			publicAgents: { used: 1, limit: null, unlimited: false },
		});
		expect(await (await request("/billing/status", "GET", undefined, org)).json()).toMatchObject({
			organizationMembers: 1,
		});
		await db.delete(schema.member);
		expect((await request("/billing/status", "GET", undefined, org)).status).toBe(404);
	});
	it("allows unconfigured development without Autumn requests", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		await profile({ visibility: "public" });
		expect(
			(await request("/agents", "POST", { name: "Dev", username: "dev-public", visibility: "public" })).status,
		).toBe(201);
		expect(provider.check).not.toHaveBeenCalled();
		expect(provider.getOrCreate).not.toHaveBeenCalled();
	});
	it("recounts while holding the sync lock and tolerates provider failures", async () => {
		await profile({ visibility: "public" });
		await billing.syncPublicAgentUsage(scope);
		expect(provider.update).toHaveBeenLastCalledWith({ customerId: owner, featureId: "agents", usage: 1 });
		provider.update.mockRejectedValue(new Error("sync outage"));
		await expect(billing.syncPublicAgentUsage(scope)).resolves.toBeUndefined();
	});
	async function approvedDevice(expiresAt: Date | null = null) {
		const r = await runtime("active", expiresAt);
		const userCode = "ABCD-1234";
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userCode));
		await db.insert(schema.approvalRequest).values({
			id: crypto.randomUUID(),
			method: "device_authorization",
			agentId: r.id,
			status: "approved",
			userCodeHash: Buffer.from(digest).toString("base64url"),
			interval: 5,
			expiresAt: new Date(Date.now() + 60_000),
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		return { agentId: r.id, userCode, username: `device-${++sequence}` };
	}

	it("allows a private retry of an approved device after public quota denial", async () => {
		await profile({ visibility: "public" });
		const device = await approvedDevice();
		expect((await request("/agents/ephemeral", "POST", { ...device, isPublic: true })).status).toBe(403);
		provider.check.mockClear();
		const privateResponse = await request("/agents/ephemeral", "POST", device);
		expect(privateResponse.status).toBe(201);
		expect((await privateResponse.json()).visibility).toBe("private");
		expect((await request("/agents/ephemeral", "POST", device)).status).toBe(200);
		expect(provider.check).not.toHaveBeenCalled();
	});

	it("serializes two runtime publications and charges one slot for an ephemeral approval retry", async () => {
		const a = await runtime();
		const b = await runtime();
		await profile({ agentAuthId: a.id });
		await profile({ agentAuthId: b.id });
		const responses = await Promise.all(
			[a, b].map(async (r) =>
				request("/agents/self/publication", "PUT", await approvedPublication(r.id), null, r.id),
			),
		);
		expect(responses.map((r) => r.status).sort()).toEqual([200, 403]);
		expect(await billing.countPublicAgents(scope)).toBe(1);
		await db.delete(schema.agentProfile);
		const device = await approvedDevice();
		expect((await request("/agents/ephemeral", "POST", { ...device, isPublic: true })).status).toBe(201);
		provider.check.mockClear();
		expect((await request("/agents/ephemeral", "POST", { ...device, isPublic: true })).status).toBe(200);
		expect(provider.check).not.toHaveBeenCalled();
	});

	it("rejects runtime expiry during the entitlement request before inserting an ephemeral profile", async () => {
		const device = await approvedDevice(new Date(Date.now() + 100));
		provider.check.mockImplementation(async ({ customerId }) => {
			await new Promise((resolve) => setTimeout(resolve, 150));
			return { customerId, allowed: true, balance: { featureId: "agents", granted: 1, unlimited: false } };
		});
		expect((await request("/agents/ephemeral", "POST", { ...device, isPublic: true })).status).toBe(409);
		expect(await billing.countPublicAgents(scope)).toBe(0);
		expect(await db.query.agentProfile.findFirst({ where: { agentAuthId: { eq: device.agentId } } })).toBeUndefined();
	});

	it("rejects kind conversion when runtime expiry passes during publication entitlement lookup", async () => {
		const r = await runtime("active", new Date(Date.now() + 100));
		const p = await profile({ kind: "ephemeral", agentAuthId: r.id });
		provider.check.mockImplementation(async ({ customerId }) => {
			await new Promise((resolve) => setTimeout(resolve, 150));
			return { customerId, allowed: true, balance: { featureId: "agents", granted: 1, unlimited: false } };
		});
		expect((await request(`/agents/${p.id}`, "PATCH", { kind: "persistent", visibility: "public" })).status).toBe(
			409,
		);
		expect(await billing.countPublicAgents(scope)).toBe(0);
		expect(await db.query.agentProfile.findFirst({ where: { id: { eq: p.id } } })).toMatchObject({
			kind: "ephemeral",
			visibility: "private",
		});
	});

	it("rechecks revocation that wins the runtime lock after the SDK lookup", async () => {
		const device = await approvedDevice();
		let release = () => {};
		let locked = () => {};
		const releaseLock = new Promise<void>((resolve) => {
			release = resolve;
		});
		const hasLock = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const revocation = db.transaction(async (tx) => {
			await tx.update(schema.agentAuth).set({ status: "revoked" }).where(eq(schema.agentAuth.id, device.agentId));
			locked();
			await releaseLock;
		});
		await hasLock;
		const response = request("/agents/ephemeral", "POST", { ...device, isPublic: true });
		try {
			await vi.waitFor(async () => {
				const [activity] = await db
					.select({ waiting: sql<number>`count(*)::int` })
					.from(sql`pg_stat_activity`)
					.where(
						sql`datname = current_database() and wait_event_type = 'Lock' and query like '%agent_auth%' and query like '%for update%'`,
					);
				expect(activity?.waiting).toBeGreaterThan(0);
			});
		} finally {
			release();
			await revocation;
		}
		expect((await response).status).toBe(409);
		expect(provider.check).not.toHaveBeenCalled();
	});

	it("rejects stale active organization membership before any quota provider call", async () => {
		await db.delete(schema.member);
		expect(
			(await request("/agents", "POST", { name: "Stale", username: "stale-org", visibility: "public" }, org)).status,
		).toBe(403);
		expect(provider.check).not.toHaveBeenCalled();
		expect(provider.getOrCreate).not.toHaveBeenCalled();
	});

	it("repairs a negative stale ledger and requires a fresh allowed response before publishing", async () => {
		let remoteUsage = 3;
		provider.check.mockImplementation(async ({ customerId }) => ({
			customerId,
			allowed: remoteUsage <= 1,
			balance: { featureId: "agents", granted: 1, remaining: 1 - remoteUsage, unlimited: false },
		}));
		provider.update.mockImplementation(async ({ usage }) => {
			remoteUsage = usage;
			return { success: true };
		});
		expect(
			(await request("/agents", "POST", { name: "Recovered", username: "recovered", visibility: "public" })).status,
		).toBe(201);
		expect(provider.check).toHaveBeenCalledTimes(2);
		expect(provider.update).toHaveBeenCalledWith({ customerId: owner, featureId: "agents", usage: 0 });
	});

	it("preserves genuine provider denial after repairing negative usage", async () => {
		provider.check.mockResolvedValue({
			customerId: owner,
			allowed: false,
			balance: { featureId: "agents", granted: 1, remaining: -2, unlimited: false },
		});
		expect(
			(await request("/agents", "POST", { name: "Denied", username: "denied", visibility: "public" })).status,
		).toBe(403);
		expect(await billing.countPublicAgents(scope)).toBe(0);
	});

	it("reports repaired status in one read and keeps organization creation on the personal customer", async () => {
		let remoteUsage = 3;
		provider.update.mockImplementation(async ({ usage }) => {
			remoteUsage = usage;
			return { success: true };
		});
		provider.check.mockImplementation(async ({ customerId, featureId }) =>
			featureId === "organization"
				? { customerId, allowed: true, flag: { featureId: "organization" } }
				: {
						customerId,
						allowed: remoteUsage <= 1,
						balance: { featureId: "agents", granted: 1, remaining: 1 - remoteUsage, unlimited: false },
					},
		);
		expect((await (await request("/billing/status")).json()).publicAgents).toEqual({
			used: 0,
			limit: 1,
			unlimited: false,
		});
		const response = await request("/billing/organization-creation", "GET", undefined, org);
		expect(await response.json()).toEqual({
			configured: true,
			available: true,
			allowed: true,
			requiredPlanId: "org",
		});
		expect(provider.check).toHaveBeenLastCalledWith(
			{ customerId: owner, featureId: "organization" },
			expect.any(Object),
		);
	});

	it("rejects missing production configuration and malformed provider identity while allowing private creation", async () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		try {
			expect(
				(await request("/agents", "POST", { name: "Prod", username: "prod-public", visibility: "public" })).status,
			).toBe(503);
			expect((await request("/agents", "POST", { name: "Private", username: "prod-private" })).status).toBe(201);
			expect(await (await request("/billing/status")).json()).toMatchObject({ configured: false, available: false });
			vi.stubEnv("AUTUMN_SECRET_KEY", "test-key-never-sent");
			provider.getOrCreate.mockResolvedValue({ id: "wrong-customer" });
			expect(
				(await request("/agents", "POST", { name: "Wrong", username: "wrong-customer", visibility: "public" }))
					.status,
			).toBe(503);
			expect(provider.check).not.toHaveBeenCalled();
		} finally {
			vi.stubEnv("NODE_ENV", "test");
		}
	});
});
