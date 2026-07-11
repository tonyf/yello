import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	prepareYello67LegacyWrappers,
	requiresYello67Maintenance,
	YELLO_67_WRAPPER_MARKER,
} from "@/lib/migration-gate";

describe("YELLO-67 production migration gate", () => {
	let pglite: PGlite;

	beforeEach(async () => {
		pglite = await PGlite.create();
		await pglite.exec(`
			CREATE TABLE "user" ("id" text PRIMARY KEY, "username" text, "role" text);
			CREATE TABLE "organization" ("id" text PRIMARY KEY, "slug" text NOT NULL, "metadata" text);
			CREATE TABLE "member" (
				"id" text PRIMARY KEY,
				"organization_id" text NOT NULL,
				"user_id" text NOT NULL,
				"role" text NOT NULL
			);
		`);
	});

	afterEach(async () => {
		await pglite.close();
	});

	function prepare() {
		return prepareYello67LegacyWrappers(async (sql, params) => {
			return (await pglite.query(sql, params)).rows as Array<Record<string, unknown>>;
		});
	}

	test("requires an explicit maintenance cutover for a populated pre-cutover production database", () => {
		expect(
			requiresYello67Maintenance({ isManagedDeployment: true, cutoverApplied: false, hasLegacyData: true }),
		).toBe(true);
	});

	test("allows fresh, non-production, and already-cut-over databases", () => {
		expect(
			requiresYello67Maintenance({ isManagedDeployment: true, cutoverApplied: false, hasLegacyData: false }),
		).toBe(false);
		expect(
			requiresYello67Maintenance({ isManagedDeployment: false, cutoverApplied: false, hasLegacyData: true }),
		).toBe(false);
		expect(requiresYello67Maintenance({ isManagedDeployment: true, cutoverApplied: true, hasLegacyData: true })).toBe(
			false,
		);
	});

	test("marks origin/main default wrappers without touching real organizations", async () => {
		await pglite.exec(`
			INSERT INTO "user" VALUES ('alice', 'alice', 'user'), ('bob', 'bob', 'user');
			INSERT INTO "organization" VALUES ('wrapper', 'alice', NULL), ('real-org', 'acme', NULL);
			INSERT INTO "member" VALUES ('wrapper-owner', 'wrapper', 'alice', 'member, owner');
		`);

		expect(await prepare()).toEqual([{ id: "wrapper", slug: "alice" }]);
		expect(
			(
				await pglite.query<{ id: string; metadata: string | null }>(
					`SELECT "id", "metadata" FROM "organization" ORDER BY "id"`,
				)
			).rows,
		).toEqual([
			{ id: "real-org", metadata: null },
			{ id: "wrapper", metadata: YELLO_67_WRAPPER_MARKER },
		]);
	});

	test("rolls back preparation when a non-wrapper handle collision remains", async () => {
		await pglite.exec(`
			INSERT INTO "user" VALUES ('alice', 'alice', 'user'), ('manual', 'manual', 'user');
			INSERT INTO "organization" VALUES
				('wrapper', 'alice', NULL),
				('ambiguous', 'manual', '{"source":"manual"}');
			INSERT INTO "member" VALUES ('wrapper-owner', 'wrapper', 'alice', 'owner');
		`);

		await expect(prepare()).rejects.toThrow(/ambiguous.*manual/i);
		expect(
			(
				await pglite.query<{ metadata: string | null }>(
					`SELECT "metadata" FROM "organization" WHERE "id" = 'wrapper'`,
				)
			).rows,
		).toEqual([{ metadata: null }]);
	});
});
