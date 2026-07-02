import { PII_CATEGORIES, type PiiCategory } from "@/lib/contact-policy";

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/g;
const SSN_PATTERN = /\b\d{3}-?\d{2}-?\d{4}\b/g;
const CREDIT_CARD_PATTERN = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;
const API_KEY_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/g;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi;
const PERSON_PATTERN = /\b(?:[Nn]ame|[Pp]erson|[Cc]ontact)\s*[:=]\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/g;
const ADDRESS_PATTERN =
	/\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,5}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place)\.?(?:,\s*[A-Za-z .'-]*[A-Za-z])?(?:,\s*[A-Z]{2})?(?:\s+\d{5}(?:-\d{4})?)?\b/gi;
const DATE_PATTERN =
	/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:Jan|January|Feb|February|Mar|March|Apr|April|May|Jun|June|Jul|July|Aug|August|Sep|Sept|September|Oct|October|Nov|November|Dec|December)\.?\s+\d{1,2},?\s+\d{4})\b/gi;
const ACCOUNT_NUMBER_PATTERN =
	/\b(?:account|acct|routing)\s*(?:number|no\.?|#)?\s*[:#=]?\s*\d[ \d-]{5,24}\d\b/gi;
const SECRET_PATTERN =
	/\b(?:password|passwd|pwd|secret|token|access[_ -]?token|refresh[_ -]?token|api[_ -]?secret)\s*[:=]\s*['"]?[A-Za-z0-9_/+=:-]{8,}['"]?/gi;

export const REDACTION_LABELS: Record<PiiCategory, string> = {
	email: "[redacted email]",
	phone: "[redacted phone]",
	ssn: "[redacted ssn]",
	credit_card: "[redacted card]",
	api_key: "[redacted api key]",
	person: "[redacted person]",
	address: "[redacted address]",
	date: "[redacted date]",
	url: "[redacted url]",
	account_number: "[redacted account number]",
	secret: "[redacted secret]",
};

const CATEGORY_PATTERNS: Partial<Record<PiiCategory, RegExp>> = {
	email: EMAIL_PATTERN,
	phone: PHONE_PATTERN,
	ssn: SSN_PATTERN,
	credit_card: CREDIT_CARD_PATTERN,
	api_key: API_KEY_PATTERN,
	person: PERSON_PATTERN,
	address: ADDRESS_PATTERN,
	date: DATE_PATTERN,
	url: URL_PATTERN,
	account_number: ACCOUNT_NUMBER_PATTERN,
	secret: SECRET_PATTERN,
};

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
	categories: readonly PiiCategory[] = PII_CATEGORIES,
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
		const categoryPattern = CATEGORY_PATTERNS[category];
		if (!categoryPattern) continue;
		const pattern = new RegExp(categoryPattern.source, categoryPattern.flags);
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

function isLikelyCreditCard(candidate: string) {
	const digits = candidate.replace(/\D/g, "");
	if (digits.length < 13 || digits.length > 19) return false;

	// Luhn validation keeps long numeric IDs from being redacted as payment cards.
	let sum = 0;
	let shouldDouble = false;

	for (let index = digits.length - 1; index >= 0; index -= 1) {
		const digit = Number.parseInt(digits[index] ?? "", 10);
		if (!Number.isInteger(digit)) return false;

		let next = digit;
		if (shouldDouble) {
			next *= 2;
			if (next > 9) next -= 9;
		}

		sum += next;
		shouldDouble = !shouldDouble;
	}

	return sum % 10 === 0;
}
