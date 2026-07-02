import {
	CATEGORY_PATTERNS,
	DEFAULT_PII_MODES,
	globalPiiPattern,
	isLikelyCreditCard,
	PII_CATEGORIES,
	type PiiCategory,
	REDACTION_LABELS,
} from "@yellobook/core/pii-patterns";

export { REDACTION_LABELS };

const DEFAULT_REDACTION_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact");

/** A single detected PII match. The raw `value` is never persisted; only `maskedPreview` is surfaced. */
export type PiiSpan = {
	category: PiiCategory;
	value: string;
	maskedPreview: string;
};

type PiiMatch = { category: PiiCategory; value: string; start: number; end: number };

export type SanitizedChatMessage = {
	sanitizedContent: string;
	redactionsApplied: boolean;
	/** Every PII value matched within the requested categories (deduped by category + value). */
	spans: PiiSpan[];
};

/**
 * Detect PII matches without modifying the content. Returns one span per distinct
 * (category, value) pair so repeated occurrences of the same value collapse to a single
 * permission decision. Credit-card candidates are Luhn-checked to avoid flagging long IDs.
 */
export function detectPiiSpans(content: string, categories: readonly PiiCategory[] = PII_CATEGORIES): PiiSpan[] {
	const seen = new Set<string>();
	const spans: PiiSpan[] = [];

	for (const { category, value } of detectPiiMatches(content, categories)) {
		const dedupeKey = `${category}:${value}`;
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		spans.push({ category, value, maskedPreview: maskPiiValue(category, value) });
	}

	return spans;
}

export async function sanitizeChatMessageContent(
	content: string,
	categories: readonly PiiCategory[] = DEFAULT_REDACTION_CATEGORIES,
): Promise<SanitizedChatMessage> {
	const matches = detectPiiMatches(content, categories);
	const sanitizedContent = applyPiiMatches(content, matches);

	return {
		sanitizedContent,
		redactionsApplied: sanitizedContent !== content,
		spans: detectPiiSpans(content, categories),
	};
}

function detectPiiMatches(content: string, categories: readonly PiiCategory[]): PiiMatch[] {
	const categorySet = new Set(categories);
	const matches: PiiMatch[] = [];

	for (const category of PII_CATEGORIES) {
		if (!categorySet.has(category)) continue;
		if (!CATEGORY_PATTERNS[category]) continue;
		const pattern = globalPiiPattern(category);
		for (const match of content.matchAll(pattern)) {
			const value = match[0];
			if (category === "credit_card" && !isLikelyCreditCard(value)) continue;
			const start = match.index ?? 0;
			matches.push({ category, value, start, end: start + value.length });
		}
	}

	return matches;
}

function applyPiiMatches(content: string, matches: readonly PiiMatch[]): string {
	const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
	const out: string[] = [];
	let cursor = 0;
	for (const match of sorted) {
		if (match.start < cursor || match.end <= match.start || match.end > content.length) continue;
		out.push(content.slice(cursor, match.start));
		out.push(REDACTION_LABELS[match.category]);
		cursor = match.end;
	}
	out.push(content.slice(cursor));
	return out.join("");
}

/** Produce a masked, non-reversible preview suitable for showing a human reviewer. */
export function maskPiiValue(category: PiiCategory, value: string): string {
	if (category === "email") {
		const atIndex = value.indexOf("@");
		if (atIndex > 0) {
			const local = value.slice(0, atIndex);
			const domain = value.slice(atIndex);
			const head = local.slice(0, 1);
			return `${head}***${domain}`;
		}
		return maskTail(value, 0);
	}
	if (category === "api_key") {
		const head = value.slice(0, 3);
		const tail = value.slice(-2);
		return `${head}***${tail}`;
	}
	if (category === "url") {
		try {
			const url = new URL(value);
			return `${url.protocol}//${url.hostname}/***`;
		} catch {
			return maskAll(value);
		}
	}
	if (category === "person" || category === "address" || category === "date") {
		return maskAll(value);
	}
	// phone / ssn / credit_card / account_number / secret: reveal only the last four characters.
	return maskTail(value, 4);
}

function maskTail(value: string, visible: number): string {
	if (value.length <= visible) {
		return "*".repeat(Math.max(value.length, 1));
	}
	return `***${value.slice(-visible)}`;
}

function maskAll(value: string): string {
	return "*".repeat(Math.max(value.length, 1));
}
