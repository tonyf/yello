import "dotenv/config";
import { defineConfig } from "drizzle-kit";
import { resolvePortlessUrl } from "./src/infra/portless";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
	throw new Error("DATABASE_URL is required to run Drizzle migrations.");
}

const isProduction = process.env.NODE_ENV === "production";

export default defineConfig({
	out: process.env.DRIZZLE_OUT ?? "./drizzle",
	schema: "./src/db/schema/index.ts",
	dialect: "postgresql",
	dbCredentials: {
		url: isProduction ? databaseUrl : resolvePortlessUrl(databaseUrl),
		ssl: isProduction,
	},
});
