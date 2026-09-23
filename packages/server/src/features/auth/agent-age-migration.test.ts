import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vitest";

test("the age migration preserves live runtimes and clears every active host deadline", async () => {
	const db = new PGlite();

	try {
		await db.exec(`
			CREATE TABLE agent_auth (id text PRIMARY KEY, status text NOT NULL, expires_at timestamp, updated_at timestamp);
			CREATE TABLE agent_host (id text PRIMARY KEY, status text NOT NULL, expires_at timestamp, updated_at timestamp);
			INSERT INTO agent_auth (id, status, expires_at) VALUES
				('live', 'active', CURRENT_TIMESTAMP + interval '1 hour'),
				('past', 'active', CURRENT_TIMESTAMP - interval '1 hour'),
				('revoked', 'revoked', CURRENT_TIMESTAMP + interval '1 hour');
			INSERT INTO agent_host (id, status, expires_at) VALUES
				('future', 'active', CURRENT_TIMESTAMP + interval '1 hour'),
				('past', 'active', CURRENT_TIMESTAMP - interval '1 hour'),
				('revoked', 'revoked', CURRENT_TIMESTAMP + interval '1 hour');
		`);
		await db.exec(
			await readFile(
				new URL("../../../drizzle/20260923181315_remove_agent_age_deadlines/migration.sql", import.meta.url),
				"utf8",
			),
		);

		const runtimes = await db.query<{ id: string; expires_at: string | null }>(
			"SELECT id, expires_at FROM agent_auth ORDER BY id",
		);

		const hosts = await db.query<{ id: string; expires_at: string | null }>(
			"SELECT id, expires_at FROM agent_host ORDER BY id",
		);

		expect(runtimes.rows).toMatchObject([
			{ id: "live", expires_at: null },
			{ id: "past", expires_at: expect.anything() },
			{ id: "revoked", expires_at: expect.anything() },
		]);
		expect(hosts.rows).toMatchObject([
			{ id: "future", expires_at: null },
			{ id: "past", expires_at: null },
			{ id: "revoked", expires_at: expect.anything() },
		]);

		await db.exec(`
			INSERT INTO agent_host (id, status, expires_at) VALUES ('new', 'active', CURRENT_TIMESTAMP - interval '1 hour');
			UPDATE agent_host SET expires_at = CURRENT_TIMESTAMP + interval '1 hour' WHERE id = 'past';
		`);

		const activeHosts = await db.query<{ expires_at: string | null }>(
			"SELECT expires_at FROM agent_host WHERE id IN ('new', 'past')",
		);

		expect(activeHosts.rows).toEqual([{ expires_at: null }, { expires_at: null }]);
	} finally {
		await db.close();
	}
});
