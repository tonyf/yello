import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ check: vi.fn() }));

vi.mock("@server/features/billing", () => ({ autumn: { check: provider.check }, billingConfigured: () => true }));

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

const testUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

const enabled = Boolean(testUrl?.match(/\/yello_agent_bind_test(?:\?|$)/));

if (process.env.AGENT_BIND_REQUIRE_DATABASE === "1" && !enabled)
	throw new Error("Use a dedicated yello_agent_bind_test database");

describe.skipIf(!enabled)("organization seat admission with PostgreSQL", () => {
	let db: (typeof import("@server/db"))["db"];
	let dbPool: (typeof import("@server/db"))["dbPool"];
	let schema: typeof import("@server/db/schema");
	let seats: typeof import("./organization-seats");
	let adapter: ReturnType<ReturnType<(typeof import("./auth/seat-adapter"))["seatAwareAdapter"]>>;
	const org = "20000000-0000-4000-8000-000000000001";
	const users = Array.from({ length: 5 }, (_, i) => `10000000-0000-4000-8000-00000000000${i + 1}`);
	beforeAll(async () => {
		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		seats = await import("./organization-seats");
		const { seatAwareAdapter } = await import("./auth/seat-adapter");
		const { organization } = await import("better-auth/plugins");
		adapter = seatAwareAdapter()({
			plugins: [organization()],
			advanced: { database: { generateId: () => crypto.randomUUID() } },
		});
	});
	beforeEach(async () => {
		await db.delete(schema.user);
		await db.delete(schema.organization);
		await db.insert(schema.user).values(
			users.map((id) => ({
				id,
				name: "Seat test",
				email: `${id}@example.test`,
				createdAt: new Date(),
				updatedAt: new Date(),
			})),
		);
		await db
			.insert(schema.organization)
			.values({ id: org, name: "Seat test", slug: "seat-test", createdAt: new Date() });
		provider.check.mockReset().mockImplementation(async () => ({
			customerId: org,
			allowed: true,
			balance: { featureId: "seats", granted: 3, unlimited: false },
		}));
	});
	afterAll(async () => {
		await db.delete(schema.user);
		await db.delete(schema.organization);
		await dbPool.close();
	});

	function add(index: number, role = "member") {
		return adapter.create({
			model: "member",
			data: { organizationId: org, userId: users[index], role, createdAt: new Date() },
		});
	}

	it("bootstraps only the first owner without a billing entitlement", async () => {
		provider.check.mockRejectedValue(new Error("Unavailable"));
		await expect(add(0)).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" });
		await add(0, "owner");
		await expect(add(1, "owner")).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" });
		expect(await seats.countOrganizationMembers(org)).toBe(1);
	});
	it("admits only one of two concurrent members claiming the last purchased seat", async () => {
		await add(0, "owner");
		await add(1);
		const results = await Promise.allSettled([add(2), add(3)]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.find((r) => r.status === "rejected")).toMatchObject({
			reason: { body: { code: "ORGANIZATION_SEAT_LIMIT_REACHED" } },
		});
		expect(await seats.countOrganizationMembers(org)).toBe(3);
	});
	it("does not bypass admission inside Better Auth transaction callbacks", async () => {
		await add(0, "owner");
		await add(1);
		await add(2);
		await expect(
			adapter.transaction((tx) =>
				tx.create({
					model: "member",
					data: { organizationId: org, userId: users[3], role: "member", createdAt: new Date() },
				}),
			),
		).rejects.toMatchObject({ body: { code: "ORGANIZATION_SEAT_LIMIT_REACHED" } });
	});
	it("keeps an invitation pending when acceptance exceeds purchased seats", async () => {
		await add(0, "owner");
		await add(1);
		await add(2);
		const { betterAuth } = await import("better-auth");
		const { bearer, organization } = await import("better-auth/plugins");
		const { seatAwareAdapter } = await import("./auth/seat-adapter");

		const auth = betterAuth({
			baseURL: "http://localhost:3000",
			secret: "seat-test-secret-at-least-32-characters",
			database: seatAwareAdapter(),
			plugins: [bearer(), organization({ teams: { enabled: true, defaultTeam: { enabled: false } } })],
			advanced: { database: { generateId: () => crypto.randomUUID() } },
		});

		const userId = users[3] ?? "";
		await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
		await db.insert(schema.session).values({
			userId,
			token: "seat-test-session",
			expiresAt: new Date(Date.now() + 60_000),
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		const [team] = await db
			.insert(schema.team)
			.values({ organizationId: org, name: "Invited team", createdAt: new Date() })
			.returning();

		if (!team) throw new Error("Missing team");

		const [invite] = await db
			.insert(schema.invitation)
			.values({
				organizationId: org,
				inviterId: users[0] ?? "",
				teamId: team.id,
				email: `${userId}@example.test`,
				role: "member",
				status: "pending",
				expiresAt: new Date(Date.now() + 60_000),
				createdAt: new Date(),
			})
			.returning();

		if (!invite) throw new Error("Missing invitation");

		const response = await auth.handler(
			new Request("http://localhost:3000/api/auth/organization/accept-invitation", {
				method: "POST",
				headers: { authorization: "Bearer seat-test-session", "content-type": "application/json" },
				body: JSON.stringify({ invitationId: invite.id }),
			}),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "ORGANIZATION_SEAT_LIMIT_REACHED" });
		expect(await db.query.invitation.findFirst({ where: { id: { eq: invite.id } } })).toMatchObject({
			status: "pending",
		});
		expect(await seats.countOrganizationMembers(org)).toBe(3);
		expect(await db.query.teamMember.findMany({ where: { userId: { eq: userId } } })).toHaveLength(0);
		provider.check.mockResolvedValue({
			customerId: org,
			allowed: true,
			balance: { featureId: "seats", granted: 4, unlimited: false },
		});

		const retry = await auth.handler(
			new Request("http://localhost:3000/api/auth/organization/accept-invitation", {
				method: "POST",
				headers: { authorization: "Bearer seat-test-session", "content-type": "application/json" },
				body: JSON.stringify({ invitationId: invite.id }),
			}),
		);

		expect(retry.status).toBe(200);
		expect(await seats.countOrganizationMembers(org)).toBe(4);
		expect(await db.query.teamMember.findMany({ where: { userId: { eq: userId } } })).toHaveLength(1);
	});

	it("releases capacity when a member leaves without waiting for provider usage updates", async () => {
		await add(0, "owner");
		await add(1);
		await add(2);
		await db.delete(schema.member).where(eq(schema.member.userId, users[1] ?? ""));
		await add(3);
		expect(await seats.countOrganizationMembers(org)).toBe(3);
	});
	it.each([
		null,
		{ customerId: "different-org", allowed: true },
		{ customerId: org, allowed: true, balance: { featureId: "seats", unlimited: true, granted: 100 } },
	])("fails closed on invalid provider responses: %j", async (response) => {
		await add(0, "owner");
		provider.check.mockResolvedValue(response);
		await expect(add(1)).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" });
	});
	it("rejects missing entitlement and revoked access", async () => {
		await add(0, "owner");
		provider.check.mockResolvedValue({ customerId: org, allowed: false });
		await expect(add(1)).rejects.toMatchObject({ status: "FORBIDDEN" });
	});
	it("rejects a seat decrease below current membership", async () => {
		await add(0, "owner");
		await add(1);
		await add(2);
		provider.check.mockResolvedValue({
			customerId: org,
			allowed: true,
			balance: { featureId: "seats", granted: 4, unlimited: false },
		});
		await add(3);
		await expect(db.transaction((tx) => seats.requireSeatPurchase(tx, org, 3))).rejects.toMatchObject({
			body: { code: "SEATS_BELOW_MEMBER_COUNT" },
		});
	});
	it("serializes seat decreases against concurrent membership growth", async () => {
		await add(0, "owner");
		await add(1);
		await add(2);
		provider.check.mockResolvedValue({
			customerId: org,
			allowed: true,
			balance: { featureId: "seats", granted: 4, unlimited: false },
		});
		let release!: () => void;
		let locked!: () => void;

		const barrier = new Promise<void>((resolve) => {
			release = resolve;
		});

		const started = new Promise<void>((resolve) => {
			locked = resolve;
		});

		const purchase = db.transaction(async (tx) => {
			await seats.requireSeatPurchase(tx, org, 3);
			locked();
			await barrier;
			provider.check.mockResolvedValue({
				customerId: org,
				allowed: true,
				balance: { featureId: "seats", granted: 3, unlimited: false },
			});
		});

		await started;
		const addition = add(3);
		release();
		await purchase;
		await expect(addition).rejects.toMatchObject({ status: "FORBIDDEN" });
	});
});
