/**
 * The shape a unique-violation actually reaches a handler in: Drizzle wraps the
 * driver failure, and Bun's SQL client carries SQLSTATE on `errno` while `code`
 * names its own error kind. Verified against postgres:17 with bun 1.3.14.
 */
export function uniqueViolation(constraint = "agent_username_unique") {
	const driverError = Object.assign(new Error(`duplicate key value violates unique constraint "${constraint}"`), {
		name: "PostgresError",
		code: "ERR_POSTGRES_SERVER_ERROR",
		errno: "23505",
		constraint,
	});
	return Object.assign(new Error("Failed query"), { name: "DrizzleQueryError", cause: driverError });
}
