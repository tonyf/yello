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

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import previews from "./connect-link-previews";
import connectLinks from "./connect-links";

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

	it("connects on accept with live default rules and retires pending requests", async () => {
		await db.insert(s.connectionPreference).values({
			userId: mira,
			peerUserId: tony,
			policy: { version: 1, rules: { communication: { pii: { modes: { email: "allow" } } } } },
		});
		await db.insert(s.connectionRequest).values({ fromUserId: mira, toUserId: tony, sendApprovedAt: now });

		const token = await linkOf(tony);
		const response = await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ peerUserId: tony, alreadyConnected: false });
		expect(await db.select().from(s.connection)).toHaveLength(1);
		// A custom policy from an earlier connection doesn't carry over.
		const preferences = await db.select().from(s.connectionPreference);
		expect(preferences.map((row) => row.policy)).toEqual([null, null]);
		expect(await db.select().from(s.connectionRequest)).toHaveLength(0);

		const again = await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" });
		expect(await again.json()).toEqual({ peerUserId: tony, alreadyConnected: true });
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

	it("rejects forged tokens, your own link, and banned owners", async () => {
		const token = await linkOf(tony);
		const forged = `${token.slice(0, -2)}AA`;

		expect((await as(mira).request(`/connect-links/${forged}/accept`, { method: "POST" })).status).toBe(404);
		expect((await as(mira).request("/connect-links/not-a-token/accept", { method: "POST" })).status).toBe(404);
		expect((await as(tony).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(400);

		await db.update(s.user).set({ banned: true }).where(eq(s.user.id, tony));
		expect((await as(mira).request(`/connect-links/${token}/accept`, { method: "POST" })).status).toBe(404);
		expect(
			await db
				.select()
				.from(s.connection)
				.where(and(eq(s.connection.userAId, tony), eq(s.connection.userBId, mira))),
		).toHaveLength(0);
	});
});
