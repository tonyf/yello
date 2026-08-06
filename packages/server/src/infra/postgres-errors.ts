/** Walk the `.cause` chain for a Postgres unique-violation (code 23505). */
export function isUniqueViolation(error: unknown): boolean {
	for (let cause = error, depth = 0; cause && typeof cause === "object" && depth < 5; depth++) {
		if ((cause as { code?: unknown }).code === "23505") return true;
		cause = (cause as { cause?: unknown }).cause;
	}
	return false;
}
