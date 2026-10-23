import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/rate-limit", () => ({
	rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/infra/portless", () => ({ getWebUrl: () => "https://yello.test" }));

const email = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue(undefined) }));

vi.mock("@server/infra/email", () => ({ sendLinkConnectionEmail: email.send }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import previews from "./connect-link-previews";
import connectLinks, { connectLinkReset } from "./connect-links";

const client = dbPool as unknown as PGlite;

const tony = "10000000-0000-4000-8000-000000000001";

const mira = "10000000-0000-4000-8000-000000000002";

const now = new Date();

function as(userId: string) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", { id: userId, name: "Person", email: `${userId}@example.test` });
			c.set("agent", null);
			c.set("agentSession", null);
			c.set("activeOrganizationId", null);
			await next();
		})
		.route("/connect-links", connectLinkReset)
		.route("/connect-links", connectLinks);
}

async function linkOf(userId: string) {
	const response = await as(userId).request("/connect-links/me");
	const { url } = (await response.json()) as { url: string };

	return url.split("/c/")[1] ?? "";
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	email.send.mockClear();
	await db.delete(s.organization);
	await db.delete(s.user);
	await db.insert(s.user).values([
		{ id: tony, name: "Tony", username: "tony", email: "tony@example.test", createdAt: now },
		{ id: mira, name: "Mira", username: "mira", email: "mira@example.test", createdAt: now },
	]);
});

afterAll(() => client.close());

describe("connect links", () => {
	it("shows only a name, handle, and avatar to a signed-out visitor", async () => {
		const token = await linkOf(tony);
		const response = await new Hono().route("/p", previews).request(`/p/${token}`);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-robots-tag")).toBe("noindex");
		expect(await response.json()).toEqual({ name: "Tony", username: "tony", image: null });
	});

	it("connects on accept with live default rules and tells the owner", async () => {
		await db.insert(s.connectionPreference).values({
			userId: mira,
			peerUserId: tony,
			policy: { version: 1, rules: { communication: { pii: { modes: { email: "allow" } } } } },
		});

		const token = await linkOf(tony);
		const response = await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ peerUserId: tony, alreadyConnected: false });
		const [connection] = await db.select().from(s.connection);
		expect(connection).toBeDefined();
		// A custom policy from an earlier connection doesn't carry over.
		const preferences = await db.select().from(s.connectionPreference);
		expect(preferences.map((row) => row.policy)).toEqual([null, null]);
		await vi.waitFor(() =>
			expect(email.send).toHaveBeenCalledWith(
				"tony@example.test",
				{ peerName: "Mira", dashboardUrl: `https://yello.test/dashboard/connections?person=${mira}` },
				{ idempotencyKey: `connect-link/${connection?.id}` },
			),
		);

		const again = await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });
		expect(await again.json()).toEqual({ peerUserId: tony, alreadyConnected: true });
	});

	it("accepts a pending request between the pair and keeps its sender's policy", async () => {
		const chosen = { version: 1 as const, rules: { communication: { pii: { modes: { email: "deny" as const } } } } };
		await db
			.insert(s.connectionRequest)
			.values({ fromUserId: tony, toUserId: mira, sendApprovedAt: now, policy: chosen });

		const token = await linkOf(tony);
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(200);

		const [request] = await db.select().from(s.connectionRequest);
		expect(request?.status).toBe("accepted");

		const [tonyToMira] = await db
			.select()
			.from(s.connectionPreference)
			.where(and(eq(s.connectionPreference.userId, tony), eq(s.connectionPreference.peerUserId, mira)));

		expect(tonyToMira?.policy).toEqual(chosen);
	});

	it("settles a pending request even when the pair is already connected", async () => {
		const chosen = { version: 1 as const, rules: { communication: { pii: { modes: { email: "deny" as const } } } } };
		const kept = { version: 1 as const, rules: { communication: { pii: { modes: { email: "allow" as const } } } } };
		await db.insert(s.connection).values({ userAId: tony, userBId: mira });
		await db.insert(s.connectionPreference).values({ userId: mira, peerUserId: tony, policy: kept });
		await db
			.insert(s.connectionRequest)
			.values({ fromUserId: tony, toUserId: mira, sendApprovedAt: now, policy: chosen });

		const token = await linkOf(tony);
		const response = await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });

		expect(await response.json()).toEqual({ peerUserId: tony, alreadyConnected: true });
		const [request] = await db.select().from(s.connectionRequest);
		expect(request?.status).toBe("accepted");
		const preferences = await db.select().from(s.connectionPreference);
		expect(Object.fromEntries(preferences.map((row) => [row.userId, row.policy]))).toEqual({
			[tony]: chosen,
			[mira]: kept,
		});
		expect(email.send).not.toHaveBeenCalled();
	});

	it("keeps rules organization members already set for each other", async () => {
		const chosen = { version: 1 as const, rules: { communication: { pii: { modes: { phone: "deny" as const } } } } };
		const [org] = await db.insert(s.organization).values({ name: "Acme", slug: "acme", createdAt: now }).returning();
		await db.insert(s.member).values([
			{ userId: tony, organizationId: org!.id, role: "member", createdAt: now },
			{ userId: mira, organizationId: org!.id, role: "member", createdAt: now },
		]);
		await db.insert(s.connectionPreference).values({ userId: tony, peerUserId: mira, policy: chosen });

		const token = await linkOf(tony);
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(200);

		const [tonyToMira] = await db
			.select()
			.from(s.connectionPreference)
			.where(and(eq(s.connectionPreference.userId, tony), eq(s.connectionPreference.peerUserId, mira)));

		expect(tonyToMira?.policy).toEqual(chosen);
	});

	it("applies a pending request's live defaults over an organization rule", async () => {
		const chosen = { version: 1 as const, rules: { communication: { pii: { modes: { phone: "deny" as const } } } } };
		const [org] = await db.insert(s.organization).values({ name: "Acme", slug: "acme", createdAt: now }).returning();
		await db.insert(s.member).values([
			{ userId: tony, organizationId: org!.id, role: "member", createdAt: now },
			{ userId: mira, organizationId: org!.id, role: "member", createdAt: now },
		]);
		await db.insert(s.connectionPreference).values({ userId: tony, peerUserId: mira, policy: chosen });
		await db
			.insert(s.connectionRequest)
			.values({ fromUserId: tony, toUserId: mira, sendApprovedAt: now, policy: null });

		const token = await linkOf(tony);
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(200);

		const [tonyToMira] = await db
			.select()
			.from(s.connectionPreference)
			.where(and(eq(s.connectionPreference.userId, tony), eq(s.connectionPreference.peerUserId, mira)));

		expect(tonyToMira?.policy).toBeNull();
	});

	it("settles an unapproved agent proposal without applying it", async () => {
		const chosen = { version: 1 as const, rules: { communication: { pii: { modes: { phone: "deny" as const } } } } };
		const [org] = await db.insert(s.organization).values({ name: "Acme", slug: "acme", createdAt: now }).returning();
		await db.insert(s.member).values([
			{ userId: tony, organizationId: org!.id, role: "member", createdAt: now },
			{ userId: mira, organizationId: org!.id, role: "member", createdAt: now },
		]);
		await db.insert(s.connectionPreference).values({ userId: tony, peerUserId: mira, policy: chosen });
		await db.insert(s.connectionRequest).values({ fromUserId: tony, toUserId: mira, policy: null });

		const token = await linkOf(tony);
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(200);

		const [request] = await db.select().from(s.connectionRequest);
		expect(request?.status).toBe("accepted");

		const [tonyToMira] = await db
			.select()
			.from(s.connectionPreference)
			.where(and(eq(s.connectionPreference.userId, tony), eq(s.connectionPreference.peerUserId, mira)));

		expect(tonyToMira?.policy).toEqual(chosen);
	});

	it("treats a deleted owner's link as unavailable", async () => {
		const token = await linkOf(tony);
		await db.delete(s.user).where(eq(s.user.id, tony));

		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(404);
	});

	it("stops accepting a link once it is reset", async () => {
		const old = await linkOf(tony);
		const reset = await as(tony).request("/connect-links/me/reset", { method: "POST" });
		const fresh = ((await reset.json()) as { url: string }).url.split("/c/")[1];

		expect(fresh).not.toBe(old);
		expect((await as(mira).request(`/connect-links/${old}/accept`, { method: "POST" })).status).toBe(404);
		expect((await new Hono().route("/p", previews).request(`/p/${old}`)).status).toBe(404);
		expect((await as(mira).request(`/connect-links/${fresh}/accept`, { method: "POST" })).status).toBe(200);
	});

	it("refuses accepts sent from another site", async () => {
		const token = await linkOf(tony);

		const response = await as(mira).request(`/connect-links/${token}/accept`, {
			method: "POST",
			headers: { origin: "https://evil.test" },
		});

		expect(response.status).toBe(403);
		expect(await db.select().from(s.connection)).toHaveLength(0);
	});

	it("rejects forged tokens, your own link, and banned owners", async () => {
		const token = await linkOf(tony);
		const forged = `${token.slice(0, -2)}AA`;

		expect((await as(mira).request(`/connect-links/${forged}/accept`, { method: "POST" })).status).toBe(404);
		// Only the canonical 43-character spelling is a token.
		expect((await as(mira).request("/connect-links/not-a-token/accept", { method: "POST" })).status).toBe(400);
		expect((await as(mira).request(`/connect-links/${token}=/accept`, { method: "POST" })).status).toBe(400);
		expect((await as(tony).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(400);

		await db.update(s.user).set({ banned: true }).where(eq(s.user.id, tony));
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(404);
		expect(
			await db
				.select()
				.from(s.connection)
				.where(and(eq(s.connection.userAId, tony), eq(s.connection.userBId, mira))),
		).toHaveLength(0);

		// A ban that has expired no longer blocks the link, even before the flag is cleared.
		await db
			.update(s.user)
			.set({ banExpires: new Date(Date.now() - 60_000) })
			.where(eq(s.user.id, tony));
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(200);
	});

	it("emails the owner again when a removed visitor reconnects", async () => {
		const token = await linkOf(tony);
		await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });
		await db.delete(s.connection);
		await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });

		await vi.waitFor(() => expect(email.send).toHaveBeenCalledTimes(2));
		const keys = email.send.mock.calls.map((call) => (call[2] as { idempotencyKey: string }).idempotencyKey);
		expect(new Set(keys).size).toBe(2);
	});
});
