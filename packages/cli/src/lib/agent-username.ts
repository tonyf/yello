import { normalizeUsername, Username } from "@yellobook/server/username";
import { CliError } from "@/lib/json-output";

const USERNAME_MAX_LENGTH = 32;

const SUFFIX_LENGTH = 6;

function shortSuffix(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(-SUFFIX_LENGTH);
}

function fitSegments(parts: readonly string[], maxLength: number): string {
	const segments: string[] = [];

	for (const part of parts) {
		const segment = normalizeUsername(part);

		if (segment) segments.push(segment);
	}

	if (segments.length === 0) return "agent";

	while (segments.join("-").length > maxLength) {
		let longest = 0;

		for (let index = 1; index < segments.length; index += 1) {
			if ((segments[index]?.length ?? 0) > (segments[longest]?.length ?? 0)) longest = index;
		}

		const segment = segments[longest] ?? "";

		if (segment.length <= 1) break;
		segments[longest] = segment.slice(0, -1).replace(/-$/, "");
	}

	return segments.filter(Boolean).join("-").slice(0, maxLength).replace(/-$/, "") || "agent";
}

export function friendlyAgentUsername(parts: readonly string[], suffix = shortSuffix()): string {
	const normalizedSuffix = normalizeUsername(suffix).slice(0, SUFFIX_LENGTH) || shortSuffix();
	const stem = fitSegments(parts, USERNAME_MAX_LENGTH - normalizedSuffix.length - 1);

	return Username.parse(`${stem}-${normalizedSuffix}`);
}

export function requestedAgentUsername(value: string): string {
	const parsed = Username.safeParse(value);

	if (parsed.success) return parsed.data;
	throw new CliError(
		"Username must be 3-32 characters using letters, numbers, or hyphens, without a leading or trailing hyphen.",
		"invalid_arguments",
	);
}
