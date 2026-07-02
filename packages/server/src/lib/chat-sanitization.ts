import { PII_CATEGORIES, type PiiCategory } from "@/lib/contact-policy";

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/g;
const SSN_PATTERN = /\b\d{3}-?\d{2}-?\d{4}\b/g;
const CREDIT_CARD_PATTERN = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;
const API_KEY_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/g;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi;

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
	url: URL_PATTERN,
};

/** A single detected PII match. The raw `value` is never persisted; only `maskedPreview` is surfaced. */
export type PiiSpan = {
	category: PiiCategory;
	value: string;
	maskedPreview: string;
};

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
	const categorySet = new Set(categories);
	const seen = new Set<string>();
	const spans: PiiSpan[] = [];

	for (const category of PII_CATEGORIES) {
		if (!categorySet.has(category)) continue;
		const categoryPattern = CATEGORY_PATTERNS[category];
		if (!categoryPattern) continue;
		const pattern = new RegExp(categoryPattern.source, categoryPattern.flags);
		for (const match of content.matchAll(pattern)) {
			const value = match[0];
			if (category === "credit_card" && !isLikelyCreditCard(value)) continue;
			const dedupeKey = `${category}:${value}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			spans.push({ category, value, maskedPreview: maskPiiValue(category, value) });
		}
	}

	return spans;
}

export async function sanitizeChatMessageContent(
	content: string,
	categories: readonly PiiCategory[] = PII_CATEGORIES,
): Promise<SanitizedChatMessage> {
	const categorySet = new Set(categories);
	let sanitizedContent = content;

	if (categorySet.has("email")) {
		sanitizedContent = sanitizedContent.replace(EMAIL_PATTERN, REDACTION_LABELS.email);
	}
	if (categorySet.has("phone")) {
		sanitizedContent = sanitizedContent.replace(PHONE_PATTERN, REDACTION_LABELS.phone);
	}
	if (categorySet.has("ssn")) {
		sanitizedContent = sanitizedContent.replace(SSN_PATTERN, REDACTION_LABELS.ssn);
	}
	if (categorySet.has("credit_card")) {
		sanitizedContent = sanitizedContent.replace(CREDIT_CARD_PATTERN, (candidate) => {
			return isLikelyCreditCard(candidate) ? REDACTION_LABELS.credit_card : candidate;
		});
	}
	if (categorySet.has("api_key")) {
		sanitizedContent = sanitizedContent.replace(API_KEY_PATTERN, REDACTION_LABELS.api_key);
	}
	if (categorySet.has("url")) {
		sanitizedContent = sanitizedContent.replace(URL_PATTERN, REDACTION_LABELS.url);
	}

	return {
		sanitizedContent,
		redactionsApplied: sanitizedContent !== content,
		spans: detectPiiSpans(content, categories),
	};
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
