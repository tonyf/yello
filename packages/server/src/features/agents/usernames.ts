import type { DbTransaction, db } from "@server/db";
import { USERNAME_MAX_LENGTH } from "@server/protocol/username";

/** Lowercase alphanumerics without characters that read ambiguously (0/o, 1/l/i). */
const SUFFIX_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** Attempts with a four-character suffix before widening to five. */
const SHORT_SUFFIX_ATTEMPTS = 5;
const ATTEMPT_LIMIT = SHORT_SUFFIX_ATTEMPTS + 3;

export function randomSuffix(length = 4): string {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	return Array.from(bytes, (byte) => SUFFIX_ALPHABET[byte % SUFFIX_ALPHABET.length]).join("");
}

/** Reduce a display name to the username character set, leaving room for `-` and a five-character suffix. */
export function slugify(name: string): string {
	const slug = name
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, USERNAME_MAX_LENGTH - 6)
		.replace(/-+$/g, "");
	return slug || "agent";
}

/**
 * Pick a generated username for a new ephemeral profile under one owner.
 * Candidates are checked with a read because a failed insert would abort the
 * surrounding transaction; the composite unique index still guards the race.
 */
export async function allocateUsername(database: typeof db | DbTransaction, userId: string, name: string) {
	for (let attempt = 0; attempt < ATTEMPT_LIMIT; attempt += 1) {
		const username = `${slugify(name)}-${randomSuffix(attempt < SHORT_SUFFIX_ATTEMPTS ? 4 : 5)}`;
		const taken = await database.query.agentProfile.findFirst({
			where: { userId: { eq: userId }, username: { eq: username } },
			columns: { id: true },
		});
		if (!taken) return username;
	}
	throw new Error("Unable to allocate a unique agent username");
}
