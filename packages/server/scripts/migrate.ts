import "dotenv/config";
import { resolve } from "node:path";
import { Pool, type PoolClient } from "pg";
import {
	prepareYello67LegacyWrappers,
	requiresYello67Maintenance,
	YELLO_67_CUTOVER_MIGRATION_TIME,
} from "../src/lib/migration-gate";
import { resolvePortlessUrl } from "../src/lib/portless";

async function readCutoverState(client: PoolClient) {
	const [{ migrations_table: migrationsTable, user_table: userTable }] = (
		await client.query<{ migrations_table: string | null; user_table: string | null }>(
			`SELECT
				to_regclass('drizzle.__drizzle_migrations')::text AS migrations_table,
				to_regclass('public.user')::text AS user_table`,
		)
	).rows;

	const cutoverApplied = migrationsTable
		? Number(
				(
					await client.query<{ created_at: string | null }>(
						`SELECT max(created_at)::text AS created_at FROM drizzle.__drizzle_migrations`,
					)
				).rows[0]?.created_at ?? 0,
			) >= YELLO_67_CUTOVER_MIGRATION_TIME
		: false;
	const hasLegacyData = userTable
		? ((await client.query<{ present: boolean }>(`SELECT EXISTS (SELECT 1 FROM "user") AS present`)).rows[0]
				?.present ?? false)
		: false;

	return { cutoverApplied, hasLegacyData };
}

async function main() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error("DATABASE_URL is required.");

	const pool = new Pool({
		connectionString: resolvePortlessUrl(databaseUrl),
		ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
		max: 1,
	});
	try {
		const client = await pool.connect();
		try {
			const state = await readCutoverState(client);
			const cutoverPendingWithData = !state.cutoverApplied && state.hasLegacyData;
			const maintenanceRequired = requiresYello67Maintenance({
				isManagedDeployment:
					process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT_ID !== undefined,
				...state,
			});
			if (maintenanceRequired && process.env.YELLO_67_MAINTENANCE_CUTOVER !== "1") {
				throw new Error(
					"YELLO-67 is a one-time non-rolling ownership cutover. Stop the API service, take a backup, set YELLO_67_MAINTENANCE_CUTOVER=1, and redeploy. The old deployment was left untouched.",
				);
			}
			if (cutoverPendingWithData) {
				const marked = await prepareYello67LegacyWrappers(async (sql, params) => {
					return (await client.query(sql, params)).rows as Array<Record<string, unknown>>;
				});
				if (marked.length > 0) {
					console.log(
						`[migration] Prepared ${marked.length} legacy personal wrapper organization(s) for YELLO-67.`,
					);
				}
			}
		} finally {
			client.release();
		}
	} finally {
		await pool.end();
	}

	const child = Bun.spawn(["bunx", "drizzle-kit", "migrate"], {
		cwd: resolve(import.meta.dir, ".."),
		stdout: "inherit",
		stderr: "inherit",
		env: process.env,
	});
	const exitCode = await child.exited;
	if (exitCode !== 0) process.exit(exitCode);
}

await main();
