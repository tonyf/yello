import { z } from "zod";

const postgresErrorSchema = z.object({
	code: z.string().optional().catch(undefined),
	errno: z.string().optional().catch(undefined),
	cause: z.unknown().optional(),
});

export function parsePostgresError(cause: unknown) {
	return postgresErrorSchema.safeParse(cause).data;
}

/**
 * Walk the `.cause` chain for a Postgres unique-violation (SQLSTATE 23505).
 *
 * Drizzle wraps driver failures in a `DrizzleQueryError`, hence the walk. Bun's
 * SQL client puts SQLSTATE on `errno` and uses `code` for its own error kind
 * (`ERR_POSTGRES_SERVER_ERROR`); PGlite, which backs the integration tests, puts
 * it on `code`. Match either.
 */
export function isUniqueViolation(cause: unknown): boolean {
	for (let depth = 0; depth < 5; depth++) {
		const details = parsePostgresError(cause);

		if (!details) return false;

		if (details.code === "23505" || details.errno === "23505") return true;
		cause = details.cause;
	}

	return false;
}
