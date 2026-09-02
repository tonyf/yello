import { type SQL, sql } from "drizzle-orm";

/**
 * Encode a JavaScript value before binding it to a PostgreSQL jsonb column.
 *
 * Bun SQL otherwise binds objects using their string coercion (`[object Object]`)
 * instead of JSON, including when the value passes through Drizzle's jsonb
 * column mapper.
 */
export function toJsonb(value: unknown): SQL {
	return sql`${JSON.stringify(value)}::jsonb`;
}
