import "dotenv/config";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { resolvePortlessUrl } from "../infra/portless";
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
const isProduction = process.env.NODE_ENV === "production";

// Local dev runs on PGlite, which is one backend session shared by every socket,
// so the statement names Bun derives from the query text collide as soon as a
// second connection (or process) runs the same query: 42P05, "prepared statement
// already exists". Unnamed statements are still parameterized and still use the
// extended protocol; they only give up pipelining and plan reuse, which matters
// in production and nowhere else.
export const dbPool = new SQL({
	url: resolvedDatabaseUrl,
	tls: isProduction ? { rejectUnauthorized: false } : false,
	prepare: isProduction,
	max: envInt("DATABASE_POOL_MAX", 10),
	// Bun's SQL timeouts are seconds, not milliseconds.
	idleTimeout: envInt("DATABASE_IDLE_TIMEOUT_SEC", 30),
	connectionTimeout: envInt("DATABASE_CONNECT_TIMEOUT_SEC", 5),
});

export const db = drizzle({ client: dbPool, relations });
