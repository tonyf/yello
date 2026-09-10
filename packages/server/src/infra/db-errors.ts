import { parsePostgresError } from "./postgres-errors";

/** Postgres unique_violation (code 23505), matched through wrapped error causes. */
export function isUniqueViolation(cause: unknown) {
	for (let depth = 0; depth < 4; depth++) {
		const details = parsePostgresError(cause);

		if (!details) return false;

		if (details.code === "23505") return true;
		cause = details.cause;
	}

	return false;
}
