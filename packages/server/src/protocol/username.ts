import { z } from "zod";

/**
 * Canonical username rule for both users and agents: 3-32 chars, lowercase
 * letters/numbers/hyphens, no leading/trailing hyphen.
 *
 * The schema trims and lowercases before validating. Lenient URL and form
 * normalization is available separately through `normalizeUsername`.
 */
export const Username = z
	.string()
	.trim()
	.toLowerCase()
	.min(3)
	.max(32)
	.regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/, "Use lowercase letters, numbers, or hyphens");

export type Username = z.infer<typeof Username>;

/** Compose an agent profile's current owner-qualified handle. */
export function composeAgentHandle(
	owner: { id: string; username: string | null } | null,
	username: string,
	userId = "",
): string {
	return `${owner?.username ?? owner?.id ?? userId}/${username}`;
}

/** Swarm role labels: short, lowercase, and unique among a swarm's active members. */
export const SwarmRole = z
	.string()
	.trim()
	.toLowerCase()
	.min(1)
	.max(32)
	.regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Use lowercase letters, numbers, or hyphens");

export function persistentAgentBindingMessage(handle: string): string {
	return `Bind this runtime to persistent profile "${handle}".`;
}

/** Normalize a raw handle from a URL path or request body (lenient). */
export function normalizeUsername(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

/** Raw-shape check used by better-auth's username plugin pre-normalization. */
export function isValidUsernameShape(value: string): boolean {
	return /^[a-zA-Z0-9-]+$/.test(value);
}

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;

/** Options fragment for better-auth's username() plugin, wired to this rule. */
export const usernamePluginOptions = {
	minUsernameLength: USERNAME_MIN_LENGTH,
	maxUsernameLength: USERNAME_MAX_LENGTH,
	usernameValidator: isValidUsernameShape,
	usernameNormalization: normalizeUsername,
} as const;
