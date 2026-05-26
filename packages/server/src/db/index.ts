import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { resolvePortlessUrl } from "../lib/portless";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is required.");
}

export const dbPool = new Pool({
	connectionString: resolvePortlessUrl(databaseUrl),
	ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
});

export const db = drizzle(dbPool);
