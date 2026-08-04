import "dotenv/config";
import { defineConfig } from "drizzle-kit";
import { resolvePortlessUrl } from "./src/infra/portless";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
	throw new Error("DATABASE_URL is required to run Drizzle migrations.");
}

export default defineConfig({
	out: process.env.DRIZZLE_OUT ?? "./drizzle",
	schema: "./src/db/schema/index.ts",
	dialect: "postgresql",
	dbCredentials: {
		// Same Portless hostname -> local port resolution the server uses (src/db/index.ts).
		url: resolvePortlessUrl(databaseUrl),
		ssl: process.env.NODE_ENV === "production",
	},
});
