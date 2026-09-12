import { ArgsValidationErrorKeys, isArgsValidationError, isCommandNotFoundError } from "gunshi";
import { z } from "zod";

/**
 * Closest known name (flag or command) to a rejected one. Only near misses are
 * offered: past a third of the name's length the "suggestion" is noise, and a
 * wrong hint costs an agent another failed invocation.
 */
export function suggestName(unknown: string, candidates: readonly string[]): string | undefined {
	let best: { name: string; distance: number } | undefined;

	for (const candidate of candidates) {
		const distance = editDistance(unknown, candidate);

		if (!best || distance < best.distance) best = { name: candidate, distance };
	}

	if (!best) return undefined;

	return best.distance <= Math.max(1, Math.floor(unknown.length / 3)) ? best.name : undefined;
}

/**
 * Flatten what `cli()` throws into the lines printed on stderr. gunshi reports
 * every argument problem at once as an `AggregateError`, and attaches the known
 * flags (or, for an unresolved command, the sibling command names) to the
 * failure so the reader gets a correction, not just a rejection.
 */
export function describeCliError(cause: unknown): string[] {
	const errors = cause instanceof AggregateError ? cause.errors : [cause];

	return errors.map((entry) => {
		const message = entry instanceof Error ? entry.message : String(entry);

		if (isCommandNotFoundError(entry)) {
			const suggestion = suggestName(entry.commandName, entry.candidates);

			return suggestion ? `${message}. Did you mean ${suggestion}?` : message;
		}

		if (!isArgsValidationError(entry) || entry.code !== ArgsValidationErrorKeys.unknownOption) return message;

		const rawName = String(entry.values.rawName ?? "");
		const candidates = z.array(z.string()).safeParse(entry.values.candidates).data ?? [];
		const suggestion = suggestName(rawName, candidates);

		return suggestion ? `${message}. Did you mean ${suggestion}?` : message;
	});
}

function editDistance(a: string, b: string): number {
	// Damerau-Levenshtein (OSA) over rolling rows: adjacent transposition costs 1,
	// so `chast` sits within the cap of `chats` — swapped letters are the typo
	// this exists to catch.
	let beforePrevious: number[] = [];
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

	for (let i = 1; i <= a.length; i++) {
		const current = [i];

		for (let j = 1; j <= b.length; j++) {
			// SAFETY: The previous row has b.length + 1 cells; j runs from 1 through b.length.
			const substitution = (previous[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
			// SAFETY: The previous row is complete and the current row already contains cell j - 1.
			let cost = Math.min(substitution, (previous[j] as number) + 1, (current[j - 1] as number) + 1);

			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				// SAFETY: i > 1 supplies the complete row two steps back, and j > 1 bounds j - 2.
				cost = Math.min(cost, (beforePrevious[j - 2] as number) + 1);
			}

			current[j] = cost;
		}

		beforePrevious = previous;
		previous = current;
	}

	// SAFETY: Every row, including the initial row, contains indices 0 through b.length.
	return previous[b.length] as number;
}
