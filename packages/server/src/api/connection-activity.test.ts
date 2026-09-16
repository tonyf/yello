import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import connections from "./connections";

const client = dbPool as unknown as PGlite;

const viewer = "10000000-0000-4000-8000-000000000001";

const oldFriend = "10000000-0000-4000-8000-000000000002";

const newFriend = "10000000-0000-4000-8000-000000000003";

const colleague = "10000000-0000-4000-8000-000000000004";

const org = "20000000-0000-4000-8000-000000000001";

function request(path: string, organizationId: string | null = org) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", { id: viewer, name: "Viewer", email: "viewer@example.test" });
			c.set("agent", null);
			c.set("agentSession", null);
			c.set("activeOrganizationId", organizationId);
			await next();
		})
		.route("/connections", connections)
		.request(`/connections${path}`);
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	await db.insert(s.user).values(
		[viewer, oldFriend, newFriend, colleague].map((id, i) => ({
			id,
			name: `Person ${i}`,
			email: `person${i}@example.test`,
			username: `person${i}`,
			createdAt: new Date("2023-01-01"),
		})),
	);
	await db.insert(s.organization).values({ id: org, name: "Org", slug: "org", createdAt: new Date("2023-01-01") });
	await db.insert(s.member).values(
		[viewer, oldFriend, colleague].map((userId) => ({
			organizationId: org,
			userId,
			role: "member",
			createdAt: new Date("2026-09-14"),
		})),
	);
	await db.insert(s.connection).values([
		{ userAId: viewer, userBId: oldFriend, createdAt: new Date("2024-01-01") },
		{ userAId: viewer, userBId: newFriend, createdAt: new Date("2025-01-01") },
	]);
}, 30_000);

afterAll(() => client.close());

it("paginates direct connections by their own dates regardless of the selected organization", async () => {
	const first = await request("?scope=direct&pageSize=1");
	expect(first.status).toBe(200);
	const page = await first.json();
	expect(page.data.map((row: { peer: { id: string } }) => row.peer.id)).toEqual([newFriend]);
	expect(page.pagination.hasMore).toBe(true);
	const second = await (await request("?scope=direct&pageSize=1&page=2")).json();
	expect(second.data.map((row: { peer: { id: string } }) => row.peer.id)).toEqual([oldFriend]);
	expect(new Date(second.data[0].createdAt).toISOString()).toBe("2024-01-01T00:00:00.000Z");
	expect(second.pagination.hasMore).toBe(false);
	expect(await (await request("?scope=direct&pageSize=1&page=2", null)).json()).toEqual(second);
	const all = await (await request("")).json();
	expect(all.data).toHaveLength(3);
	expect(
		new Date(all.data.find((row: { peer: { id: string } }) => row.peer.id === oldFriend).createdAt).toISOString(),
	).toBe("2026-09-14T00:00:00.000Z");
});

it("places newly resolved old requests on the first activity pages, with deterministic timestamp ties", async () => {
	const rejected = "30000000-0000-4000-8000-000000000001";
	const denied = "30000000-0000-4000-8000-000000000002";
	const pending = "30000000-0000-4000-8000-000000000003";
	await db.insert(s.connectionRequest).values([
		{
			id: rejected,
			fromUserId: viewer,
			toUserId: oldFriend,
			createdAt: new Date("2024-01-01"),
			rejectedAt: new Date("2026-09-15"),
		},
		{
			id: denied,
			fromUserId: viewer,
			toUserId: oldFriend,
			createdAt: new Date("2024-01-02"),
			sendDeniedAt: new Date("2026-09-15"),
		},
		{
			id: pending,
			fromUserId: viewer,
			toUserId: newFriend,
			createdAt: new Date("2025-01-01"),
			sendApprovedAt: new Date("2025-01-01"),
		},
	]);
	const ids: string[] = [];
	let cursor: string | null = null;

	for (let page = 1; page <= 3; page++) {
		const response = await request(
			`/requests?direction=outgoing&order=activity&pageSize=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
		);

		expect(response.status).toBe(200);
		const result = await response.json();
		ids.push(result.data[0].id);
		cursor = result.pagination.nextCursor;
		expect(result.pagination.hasMore).toBe(page < 3);
	}

	expect(ids).toEqual([denied, rejected, pending]);
	const original = await (await request("/requests?direction=outgoing&pageSize=1")).json();
	expect(original.data[0].id).toBe(pending);
});

it("keeps request history stable when unresolved rows move above its cursor", async () => {
	await db.delete(s.connectionRequest);
	const ids = Array.from({ length: 6 }, (_, i) => `30000000-0000-4000-8000-${String(i + 11).padStart(12, "0")}`);
	await db.insert(s.connectionRequest).values(
		ids.slice(0, 5).map((id, i) => ({
			id,
			fromUserId: viewer,
			toUserId: oldFriend,
			createdAt: new Date(`2026-01-0${5 - i}`),
			sendApprovedAt: new Date(`2026-01-0${5 - i}`),
			rejectedAt: i === 2 ? null : new Date(`2026-01-0${5 - i}`),
		})),
	);
	const url = "/requests?direction=outgoing&order=activity&pageSize=2";
	const first = await (await request(url)).json();
	expect(first.data.map((row: { id: string }) => row.id)).toEqual(ids.slice(0, 2));
	const cursor = first.pagination.nextCursor;
	expect(cursor).toBeTruthy();
	await db
		.update(s.connectionRequest)
		.set({ rejectedAt: new Date("2026-09-15") })
		.where(eq(s.connectionRequest.id, ids[2]));
	await db.delete(s.connectionRequest).where(eq(s.connectionRequest.id, ids[0]));
	await db
		.insert(s.connectionRequest)
		.values({ id: ids[5], fromUserId: viewer, toUserId: oldFriend, rejectedAt: new Date("2026-09-16") });
	const older = await (await request(`${url}&cursor=${encodeURIComponent(cursor)}`)).json();
	expect(older.data.map((row: { id: string }) => row.id)).toEqual(ids.slice(3, 5));
	expect(older.pagination).toMatchObject({ hasMore: false, nextCursor: null });
	const refreshed = await (await request(url)).json();
	expect(refreshed.data.map((row: { id: string }) => row.id)).toEqual([ids[5], ids[2]]);

	for (const invalid of [
		`${url}&cursor=${cursor}x`,
		`${url.replace("outgoing", "incoming")}&cursor=${cursor}`,
		`${url}&scope=active&cursor=${cursor}`,
		`${url}&page=2`,
		`/requests?cursor=${cursor}`,
	])
		expect((await request(invalid)).status).toBe(400);
});
