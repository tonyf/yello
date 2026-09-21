import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import routes from "./connection-requests";

const client = dbPool as unknown as PGlite;

const alice = "10000000-0000-4000-8000-000000000001";

const bob = "10000000-0000-4000-8000-000000000002";

function request(userId: string, path: string, method: string, body: unknown) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", { id: userId, name: "Owner", email: "private@example.test" });
			c.set("agent", null);
			c.set("agentSession", null);
			await next();
		})
		.route("/", routes)
		.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	await db.insert(s.user).values(
		[alice, bob].map((id, i) => ({
			id,
			name: "Owner",
			username: i ? "bob" : "alice",
			email: `${i}@example.test`,
			createdAt: new Date(),
		})),
	);
}, 30_000);

afterAll(() => client.close());

beforeEach(async () => {
	vi.clearAllMocks();
	await db.delete(s.connectionRequest);
	await db.delete(s.connection);
});

it("counts committed creation once and excludes a repeated pending request", async () => {
	expect((await request(alice, "/", "POST", { username: "bob", reason: "private reason" })).status).toBe(201);
	expect((await request(alice, "/", "POST", { username: "bob" })).status).toBe(409);
	expect(
		vi
			.mocked(captureServerUsage)
			.mock.calls.map(([event]) => event)
			.filter((event) => event.event === "connection_request_created"),
	).toEqual([{ event: "connection_request_created", initiator: "human" }]);
});

it.each([
	["approve_send", "deny_send", alice, null],
	["accept", "reject", bob, new Date()],
] as const)("serializes competing %s and %s decisions", async (first, second, userId, sendApprovedAt) => {
	const [row] = await db
		.insert(s.connectionRequest)
		.values({ fromUserId: alice, toUserId: bob, sendApprovedAt })
		.returning();

	// Hold both reads at the same pre-transition snapshot to exercise the conditional updates.
	const find = db.query.connectionRequest.findFirst.bind(db.query.connectionRequest);
	const bothRead = Promise.withResolvers<void>();
	let reads = 0;

	const spy = vi.spyOn(db.query.connectionRequest, "findFirst").mockImplementation((...args) => {
		const query = find(...args);
		const execute = query.execute.bind(query);
		vi.spyOn(query, "execute").mockImplementation(async () => {
			const result = await execute();

			if (++reads === 2) bothRead.resolve();
			await bothRead.promise;

			return result;
		});

		return query;
	});

	try {
		const responses = await Promise.all(
			[first, second].map((action) => request(userId, `/${row!.id}`, "PATCH", { action })),
		);

		expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
		const current = await find({ where: { id: { eq: row!.id } } });

		const resolved = vi
			.mocked(captureServerUsage)
			.mock.calls.map(([event]) => event)
			.filter((event) => event.event === "connection_request_resolved");

		expect(resolved).toEqual(
			current?.status === "pending" ? [] : [{ event: "connection_request_resolved", decision: current?.status }],
		);
	} finally {
		spy.mockRestore();
	}
});
