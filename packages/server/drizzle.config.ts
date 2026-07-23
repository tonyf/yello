import "dotenv/config";
import { defineConfig } from "drizzle-kit";
import { resolvePortlessUrl } from "./src/lib/platform/portless";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
	throw new Error("DATABASE_URL is required to run Drizzle migrations.");
}

export default defineConfig({
	out: "./drizzle",
	schema: ["./src/db/auth-schema.ts", "./src/db/schema.ts", "./src/db/relations.ts"],
	dialect: "postgresql",
	dbCredentials: {
		// Same Portless hostname -> local port resolution the server uses (src/db/index.ts).
		url: resolvePortlessUrl(databaseUrl),
		ssl: process.env.NODE_ENV === "production",
	},
});
