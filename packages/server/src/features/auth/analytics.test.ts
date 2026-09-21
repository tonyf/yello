import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client }), dbPool: client };
});

vi.mock("@server/infra/server-usage", () => ({ identifyServerUser: vi.fn() }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn() } }));

import { db, dbPool } from "@server/db";
import { user } from "@server/db/schema";
import { identifyServerUser } from "@server/infra/server-usage";
import { identifyAnalyticsUser } from "./analytics";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	vi.clearAllMocks();

	for (const variable of [
		"POSTHOG_API_KEY",
		"POSTHOG_HOST",
		"POSTHOG_API_HOST",
		"POSTHOG_PROJECT_ID",
		"POSTHOG_PERSONAL_API_KEY",
	])
		vi.stubEnv(variable, "configured");
	await db.delete(user);
	await db.insert(user).values({
		id: owner,
		name: "Owner",
		email: "owner@example.test",
		username: "owner",
		bio: "private",
		createdAt: new Date(),
	});
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await client.close();
});

it("selects current profile fields without requiring browser consent", async () => {
	await identifyAnalyticsUser(owner);
	expect(identifyServerUser).toHaveBeenLastCalledWith({
		id: owner,
		name: "Owner",
		email: "owner@example.test",
		username: "owner",
	});
	await db
		.update(user)
		.set({ name: "Updated", email: "updated@example.test", username: null })
		.where(eq(user.id, owner));
	await identifyAnalyticsUser(owner);
	expect(identifyServerUser).toHaveBeenLastCalledWith({
		id: owner,
		name: "Updated",
		email: "updated@example.test",
		username: null,
	});
});

it("does not recreate a deleted account or identify when configuration is incomplete", async () => {
	vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
	await identifyAnalyticsUser(owner);
	expect(identifyServerUser).not.toHaveBeenCalled();
	vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "configured");
	await db.delete(user).where(eq(user.id, owner));
	await identifyAnalyticsUser(owner);
	expect(identifyServerUser).not.toHaveBeenCalled();
});

it("does not fail authentication when analytics fails", async () => {
	vi.mocked(identifyServerUser).mockImplementationOnce(() => {
		throw new Error("private transport details");
	});
	await expect(identifyAnalyticsUser(owner)).resolves.toBeUndefined();
});
