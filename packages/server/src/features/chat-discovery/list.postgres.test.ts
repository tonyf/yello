import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const queries = vi.hoisted(() => [] as { text: string; params: unknown[] }[]);

vi.mock("@server/db", async () => {
	const { Pool } = await import("pg");
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const client = new Pool({ connectionString: process.env.CHAT_DISCOVERY_TEST_DATABASE_URL });

	return {
		dbPool: client,
		db: drizzle({ client, logger: { logQuery: (text, params) => queries.push({ text, params }) } }),
	};
});

type Plan = {
	"Relation Name"?: string;
	"Actual Rows": number;
	"Actual Loops": number;
	"Rows Removed by Filter"?: number;
	"Rows Removed by Index Recheck"?: number;
	Plans?: Plan[];
};

function chatRowsVisited(plan: Plan): number {
	const own =
		plan["Relation Name"] === "chat"
			? (plan["Actual Rows"] +
					(plan["Rows Removed by Filter"] ?? 0) +
					(plan["Rows Removed by Index Recheck"] ?? 0)) *
				plan["Actual Loops"]
			: 0;

	return own + (plan.Plans?.reduce((sum, child) => sum + chatRowsVisited(child), 0) ?? 0);
}

const databaseUrl = process.env.CHAT_DISCOVERY_TEST_DATABASE_URL;

const enabled = Boolean(databaseUrl?.match(/\/yello_(chat_discovery|agent_bind)_test(?:\?|$)/));

if (process.env.CHAT_DISCOVERY_REQUIRE_DATABASE === "1" && !enabled)
	throw new Error("CHAT_DISCOVERY_TEST_DATABASE_URL must target a dedicated yello_chat_discovery_test database");

describe.skipIf(!enabled)("discovery pagination with PostgreSQL and migrated indexes", () => {
	let pool: Pool;
	let list: (typeof import("./list"))["listDiscoveryChats"];
	let recent: (typeof import("./list"))["listRecentDiscoveryChats"];
	let encode: (typeof import("./cursor"))["encodeDiscoveryCursor"];
	const owner = crypto.randomUUID();
	const profile = `80000000-0000-4000-8000-${owner.slice(-12)}`;
	const count = 20000;
	const limit = 100;

	beforeAll(async () => {
		const database = await import("@server/db");
		// SAFETY: the isolated module factory above supplies the pg Pool used by this test.
		pool = database.dbPool as unknown as Pool;
		({ listDiscoveryChats: list, listRecentDiscoveryChats: recent } = await import("./list"));
		({ encodeDiscoveryCursor: encode } = await import("./cursor"));
		await pool.query(
			`INSERT INTO "user" (id, name, email, username, created_at, updated_at)
			 VALUES ($1::uuid, 'Discovery plan fixture', $1::text || '@example.test', $1::text, now(), now());`,
			[owner],
		);
		await pool.query(
			`INSERT INTO agent_profile (id, name, username, user_id, kind, visibility, created_at, updated_at)
			 VALUES ($1, 'Selected', 'selected', $2, 'persistent', 'private', now(), now());`,
			[profile, owner],
		);
		await pool.query(
			`WITH peers AS (
			 INSERT INTO agent_profile (id, name, username, user_id, kind, visibility, created_at, updated_at)
			 SELECT ((CASE WHEN n % 2 = 0 THEN '1' ELSE 'f' END) || substring(replace(gen_random_uuid()::text, '-', '') from 2))::uuid,
			 'Peer', 'peer-' || n, $1::uuid, 'persistent', 'private', now(), now()
			 FROM generate_series(1, $3::int) n RETURNING id, username
			)
			INSERT INTO chat (id, "agentAId", "agentBId", "createdAt")
			SELECT gen_random_uuid(), LEAST(id, $2::uuid), GREATEST(id, $2::uuid),
			 '2026-09-11 00:00:00.123456'::timestamp + (substring(username from 6)::int / 10) * interval '1 microsecond'
			FROM peers;`,
			[owner, profile, count],
		);
		await pool.query("ANALYZE chat");
	}, 30000);

	afterAll(async () => {
		if (!pool) return;
		await pool.query('DELETE FROM "user" WHERE id = $1', [owner]);
		await pool.end();
	});

	test("first, middle, and final pages inspect only bounded rows from both participant orders", async () => {
		const expected = await pool.query<{ id: string; createdAt: string }>(
			`SELECT id, to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "createdAt"
			 FROM chat WHERE "agentAId" = $1 OR "agentBId" = $1 ORDER BY "createdAt", id`,
			[profile],
		);

		expect(expected.rows).toHaveLength(count);

		const sides = await pool.query<{ a: number; b: number }>(
			`SELECT count(*) FILTER (WHERE "agentAId" = $1)::int a,
			 count(*) FILTER (WHERE "agentBId" = $1)::int b FROM chat`,
			[profile],
		);

		expect(sides.rows[0]).toEqual({ a: count / 2, b: count / 2 });
		const through = expected.rows.at(-1)!;

		for (const offset of [0, count / 2, count - limit]) {
			queries.length = 0;

			const cursor = offset
				? encode({
						version: 1,
						profileId: profile,
						through,
						after: expected.rows[offset - 1]!,
						expiresAt: Date.now() + 600000,
					})
				: undefined;

			const page = await list(profile, limit, cursor);
			expect(page.data.map(({ id, createdAt }) => ({ id, createdAt }))).toEqual(
				expected.rows.slice(offset, offset + limit),
			);
			expect(Boolean(page.cursor)).toBe(offset + limit < count);
			const ordered = queries.filter((query) => query.text.includes('from "chat"'));
			expect(ordered).toHaveLength(offset ? 1 : 2);

			for (const query of ordered) {
				const explained = await pool.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
					`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`,
					query.params,
				);

				const visited = chatRowsVisited(explained.rows[0]!["QUERY PLAN"][0].Plan);
				expect(visited, `chat rows visited at offset ${offset}`).toBeLessThanOrEqual(2 * (limit + 1));
			}
		}
	}, 30000);

	test("the recent sample uses bounded descending index scans across both participant orders", async () => {
		const expected = await pool.query<{ id: string }>(
			`SELECT id FROM chat WHERE "agentAId" = $1 OR "agentBId" = $1
			 ORDER BY "createdAt" DESC, id DESC LIMIT $2`,
			[profile, limit],
		);

		queries.length = 0;
		const page = await recent(profile, limit);
		expect(page.data.map(({ id }) => id)).toEqual(expected.rows.map(({ id }) => id));
		expect(page.hasMore).toBe(true);
		const ordered = queries.filter((query) => query.text.includes('from "chat"'));
		expect(ordered).toHaveLength(1);
		const query = ordered[0]!;

		const explained = await pool.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
			`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`,
			query.params,
		);

		expect(chatRowsVisited(explained.rows[0]!["QUERY PLAN"][0].Plan)).toBeLessThanOrEqual(2 * (limit + 1));
	});
});
