/** Postgres unique_violation (code 23505), matched through wrapped error causes. */
export function isUniqueViolation(error: unknown) {
	let candidate: unknown = error;
	for (let depth = 0; depth < 4 && candidate && typeof candidate === "object"; depth++) {
		if ((candidate as { code?: unknown }).code === "23505") return true;
		candidate = (candidate as { cause?: unknown }).cause;
	}
	return false;
}
