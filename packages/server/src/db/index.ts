import { resolvePortlessUrl } from "@server/infra/portless";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { mergeRelationDefinitions } from "./merge-relations";
import { relations } from "./relations";
import { authRelations } from "./schema/auth";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
	throw new Error("DATABASE_URL is required.");
}

const resolvedDatabaseUrl = resolvePortlessUrl(databaseUrl);

const isProduction = process.env.NODE_ENV === "production";

export const dbPool = new SQL({
	url: resolvedDatabaseUrl,
	tls: isProduction ? { rejectUnauthorized: false } : false,
	prepare: isProduction,
});

export const db = drizzle({
	client: dbPool,
	relations: mergeRelationDefinitions(authRelations, relations),
});

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
