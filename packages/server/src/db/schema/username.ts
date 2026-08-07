import { sql, isNull, and } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * Database-enforced shared namespace for personal usernames and organization slugs.
 * PostgreSQL triggers keep this registry synchronized with the Better Auth tables.
 */
export const handleRegistry = pgTable(
	"handle_registry",
	{
		handle: text().primaryKey(),
		ownerType: text({ enum: ["user", "organization"] }).notNull(),
		ownerId: text().notNull(),
	},
	(table) => [
		uniqueIndex().on(table.ownerType, table.ownerId),
		check("handleRegistry_owner_type_check", sql`${table.ownerType} IN ('user', 'organization')`),
	],
);
