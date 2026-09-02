import { USERNAME_MAX_LENGTH } from "@server/protocol/username";

/** Lowercase alphanumerics without characters that read ambiguously (0/o, 1/l/i). */
const SUFFIX_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const DEFAULT_SLUG = "agent";
export const DEFAULT_SUFFIX_LENGTH = 4;
export const EXTENDED_SUFFIX_LENGTH = 5;
/** Attempts with the default suffix before widening it. */
export const SUFFIX_RETRY_LIMIT = 5;

/**
 * Reduce a display name to the username character set. Leaves room for the
 * hyphen and the widest suffix so the result always fits the username rule.
 */
export function slugifyAgentName(name: string, maxLength = USERNAME_MAX_LENGTH - EXTENDED_SUFFIX_LENGTH - 1): string {
	const slug = name
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, maxLength)
		.replace(/-+$/g, "");
	return slug || DEFAULT_SLUG;
}

export function generateUsernameSuffix(length = DEFAULT_SUFFIX_LENGTH): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let suffix = "";
	for (const byte of bytes) suffix += SUFFIX_ALPHABET[byte % SUFFIX_ALPHABET.length];
	return suffix;
}

/** Suffix width for the given zero-based attempt number. */
export function suffixLengthForAttempt(attempt: number): number {
	return attempt < SUFFIX_RETRY_LIMIT ? DEFAULT_SUFFIX_LENGTH : EXTENDED_SUFFIX_LENGTH;
}

/**
 * Candidate username for one attempt. Ephemeral agents are never named by
 * their creator; the slug keeps handles readable and the suffix keeps them
 * unique per owner.
 */
export function ephemeralUsernameCandidate(name: string, attempt = 0): string {
	return `${slugifyAgentName(name)}-${generateUsernameSuffix(suffixLengthForAttempt(attempt))}`;
}

/** Swarm names follow the same shape with a fixed prefix. */
export function swarmNameCandidate(attempt = 0): string {
	return `swarm-${generateUsernameSuffix(suffixLengthForAttempt(attempt))}`;
}

export const USERNAME_ATTEMPT_LIMIT = SUFFIX_RETRY_LIMIT + 3;
