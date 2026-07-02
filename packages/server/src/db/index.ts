import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { resolvePortlessUrl } from "../lib/portless";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is required.");
}

function envInt(name: string, fallback: number) {
	const parsed = Number.parseInt(process.env[name] ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const dbPool = new Pool({
	connectionString: resolvePortlessUrl(databaseUrl),
	ssl:
		process.env.NODE_ENV === "production"
			? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
			: false,
	max: envInt("DATABASE_POOL_MAX", 10),
	idleTimeoutMillis: envInt("DATABASE_IDLE_TIMEOUT_MS", 30_000),
	connectionTimeoutMillis: envInt("DATABASE_CONNECT_TIMEOUT_MS", 5_000),
});

export const db = drizzle(dbPool);
