import { readdir, readFile } from "node:fs/promises";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/billing", () => ({
	billingConfigured: () => true,
	autumn: { customers: { get: provider.get }, billing: { update: provider.update } },
}));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { closeBillingScope, prepareUserBillingClosure, requireOpenBillingScope } from "./billing-closure";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const peer = "10000000-0000-4000-8000-000000000002";

const org = "20000000-0000-4000-8000-000000000001";

const paid = { id: "subscription", planId: "standard", status: "active", canceledAt: null, expiresAt: null };

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	vi.resetAllMocks();
	await db.delete(s.user);
	await db.delete(s.organization);
	await db.delete(s.billingClosure);
	await db
		.insert(s.user)
		.values([owner, peer].map((id) => ({ id, email: `${id}@example.test`, name: "Owner", createdAt: new Date() })));
	await db.insert(s.organization).values({ id: org, name: "Example team", slug: "example", createdAt: new Date() });
	provider.get.mockImplementation(async ({ customerId }) => ({ id: customerId, subscriptions: [] }));
	provider.update.mockResolvedValue({ customerId: owner });
});

afterAll(() => client.close());

it("cancels the exact billing scope and verifies provider state without deleting billing history", async () => {
	provider.get
		.mockResolvedValueOnce({ id: owner, subscriptions: [paid] })
		.mockResolvedValueOnce({ id: owner, subscriptions: [{ ...paid, canceledAt: 1, expiresAt: Date.now() + 1000 }] });
	await closeBillingScope(owner, "user");
	expect(provider.update).toHaveBeenCalledWith({
		customerId: owner,
		subscriptionId: paid.id,
		cancelAction: "cancel_end_of_cycle",
	});
	expect((await db.select().from(s.billingClosure))[0].cancellationVerifiedAt).toBeInstanceOf(Date);
	await expect(db.transaction((tx) => requireOpenBillingScope(tx, owner))).rejects.toMatchObject({
		status: "CONFLICT",
	});
	await expect(db.transaction((tx) => requireOpenBillingScope(tx, org))).resolves.toBeUndefined();
});

it("does not cancel another owner's organization on personal closure", async () => {
	await db
		.insert(s.member)
		.values([owner, peer].map((userId) => ({ userId, organizationId: org, role: "owner", createdAt: new Date() })));
	await prepareUserBillingClosure(owner);
	expect(provider.get).toHaveBeenCalledWith({ customerId: owner });
	expect(provider.get).not.toHaveBeenCalledWith({ customerId: org });
});

it("requires the last organization owner to transfer or close the organization first", async () => {
	await db.insert(s.member).values({ userId: owner, organizationId: org, role: "admin,owner", createdAt: new Date() });
	await expect(prepareUserBillingClosure(owner)).rejects.toMatchObject({ status: "CONFLICT" });
	expect(provider.get).not.toHaveBeenCalled();
	expect(await db.select().from(s.billingClosure)).toHaveLength(0);
});

it.each(["active", "scheduled"])("fails closed if a %s subscription remains uncancelled", async (status) => {
	provider.get.mockResolvedValue({ id: org, subscriptions: [{ ...paid, status }] });
	await expect(closeBillingScope(org, "organization")).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" });
	expect((await db.select().from(s.billingClosure))[0].cancellationVerifiedAt).toBeNull();
	expect(await db.query.organization.findFirst({ where: { id: { eq: org } } })).toBeTruthy();
});

it("permits absence only for the provider's explicit missing-customer error", async () => {
	provider.get.mockRejectedValue({ statusCode: 404, body: JSON.stringify({ code: "customer_not_found" }) });
	await expect(closeBillingScope(owner, "user")).resolves.toBeUndefined();
	provider.get.mockRejectedValue({ statusCode: 404, body: "upstream route not found" });
	await expect(closeBillingScope(org, "organization")).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" });
});

it("keeps real Better Auth login credentials and sessions intact if cancellation fails", async () => {
	const auth = betterAuth({
		baseURL: "http://localhost:3000",
		secret: "test-secret-at-least-thirty-two-characters-long",
		database: drizzleAdapter(db, { provider: "pg", schema: s }),
		advanced: { database: { generateId: () => crypto.randomUUID() } },
		emailAndPassword: { enabled: true },
		user: { deleteUser: { enabled: true, beforeDelete: (user) => prepareUserBillingClosure(user.id) } },
	});

	const signup = await auth.handler(
		new Request("http://localhost:3000/api/auth/sign-up/email", {
			method: "POST",
			headers: { "content-type": "application/json", origin: "http://localhost:3000" },
			body: JSON.stringify({ name: "Delete test", email: "delete@example.test", password: "Test-password-123!" }),
		}),
	);

	expect(signup.status).toBe(200);
	const { user } = await signup.json();
	provider.get.mockRejectedValue(new Error("Provider unavailable"));

	const response = await auth.handler(
		new Request("http://localhost:3000/api/auth/delete-user", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: "http://localhost:3000",
				cookie: signup.headers.get("set-cookie")!,
			},
			body: JSON.stringify({ password: "Test-password-123!" }),
		}),
	);

	expect(response.status).toBe(503);
	expect(await db.select().from(s.account).where(eq(s.account.userId, user.id))).toHaveLength(1);
	expect(await db.select().from(s.session).where(eq(s.session.userId, user.id))).toHaveLength(1);
	expect(await db.query.user.findFirst({ where: { id: { eq: user.id } } })).toBeTruthy();
});
