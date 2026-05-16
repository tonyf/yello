import "dotenv/config";
import { defineConfig } from "drizzle-kit";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
	throw new Error("DATABASE_URL is required to run Drizzle migrations.");
}

export default defineConfig({
	out: "./drizzle",
	schema: ["./src/db/auth-schema.ts", "./src/db/schema.ts", "./src/db/relations.ts"],
	dialect: "postgresql",
	dbCredentials: {
		url: databaseUrl,
		ssl: process.env.NODE_ENV === "production",
	},
});
