/** Exponential retry delay with jitter, capped at 30 seconds. */
export function recoveryBackoff(attempt: number) {
	return Math.round(Math.min(30000, 1000 * 2 ** Math.min(Math.max(0, attempt - 1), 5)) * (0.5 + Math.random() * 0.5));
}
