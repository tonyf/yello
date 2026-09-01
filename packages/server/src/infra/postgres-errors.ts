/**
 * Walk the `.cause` chain for a Postgres unique-violation (SQLSTATE 23505).
 *
 * Drizzle wraps driver failures in a `DrizzleQueryError`, hence the walk. Bun's
 * SQL client puts SQLSTATE on `errno` and uses `code` for its own error kind
 * (`ERR_POSTGRES_SERVER_ERROR`); PGlite, which backs the integration tests, puts
 * it on `code`. Match either.
 */
export function isUniqueViolation(error: unknown): boolean {
	for (let cause = error, depth = 0; cause && typeof cause === "object" && depth < 5; depth++) {
		const { code, errno } = cause as { code?: unknown; errno?: unknown };
		if (code === "23505" || errno === "23505") return true;
		cause = (cause as { cause?: unknown }).cause;
	}
	return false;
}
