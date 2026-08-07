import "dotenv/config";
import { resolvePortlessUrl } from "../infra/portless";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { Pool } from "pg";
import { relations } from "./relations";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is required.");
}

function envInt(name: string, fallback: number) {
	const parsed = Number.parseInt(process.env[name] ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const resolvedDatabaseUrl = resolvePortlessUrl(databaseUrl);
const client = new SQL({
	url: resolvedDatabaseUrl,
	ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
	adapter: "postgres",
});

/**
 * Raw transactional worker queries still use node-postgres. Keep this pool
 * explicit instead of passing it through Drizzle so application queries use
 * the Bun SQL driver while worker leases retain their existing transaction API.
 */
export const dbPool = new Pool({
	connectionString: resolvedDatabaseUrl,
	ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
	max: envInt("DATABASE_POOL_MAX", 10),
	idleTimeoutMillis: envInt("DATABASE_IDLE_TIMEOUT_MS", 30_000),
	connectionTimeoutMillis: envInt("DATABASE_CONNECT_TIMEOUT_MS", 5_000),
});

export const db = drizzle({ client, relations });
