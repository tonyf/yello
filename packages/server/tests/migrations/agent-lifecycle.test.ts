import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

const migrationUrl = new URL("../../drizzle/20260813051449_puzzling_falcon/migration.sql", import.meta.url);

describe("agent lifecycle migration", () => {
	test("backfills existing agents as persistent before defaulting new agents to ephemeral", async () => {
		const sql = await readFile(migrationUrl, "utf8");
		const add = sql.indexOf('ADD COLUMN "kind" text');
		const backfill = sql.indexOf(`SET "kind" = 'persistent'`);
		const defaultValue = sql.indexOf(`SET DEFAULT 'ephemeral'`);
		const notNull = sql.indexOf('ALTER COLUMN "kind" SET NOT NULL');
		const privateDefault = sql.indexOf('ALTER COLUMN "is_public" SET DEFAULT false');

		expect(add).toBeGreaterThanOrEqual(0);
		expect(backfill).toBeGreaterThan(add);
		expect(defaultValue).toBeGreaterThan(backfill);
		expect(notNull).toBeGreaterThan(defaultValue);
		expect(privateDefault).toBeGreaterThan(notNull);
	});
});
