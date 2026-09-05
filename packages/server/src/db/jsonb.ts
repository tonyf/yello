import { type SQL, sql } from "drizzle-orm";

/**
 * Encode a JavaScript value before binding it to a PostgreSQL jsonb column.
 *
 * The intermediate text cast keeps Bun SQL's prepared-statement serializer from
 * encoding the JSON string a second time. It also supports unprepared queries,
 * where binding an object directly would produce `[object Object]`.
 */
export function toJsonb(value: unknown): SQL {
	return sql`${JSON.stringify(value)}::text::jsonb`;
}
