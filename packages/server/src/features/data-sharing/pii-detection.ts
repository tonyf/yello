import type { PiiCategory } from "@server/protocol/pii";

/** Server-owned deterministic and best-effort detection patterns. */
export const CATEGORY_PATTERNS: Record<PiiCategory, RegExp> = {
	email: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
	phone: /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/,
	ssn: /\b\d{3}-?\d{2}-?\d{4}\b/,
	credit_card: /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/,
	api_key: /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/,
	url: /\bhttps?:\/\/[^\s<>"']+/i,
	person: /\b(?:[Nn]ame|[Pp]erson|[Cc]ontact)\s*[:=]\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/,
	address:
		/\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,5}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place)\.?(?:,\s*[A-Za-z .'-]*[A-Za-z])?(?:,\s*[A-Z]{2})?(?:\s+\d{5}(?:-\d{4})?)?\b/i,
	date: /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:Jan|January|Feb|February|Mar|March|Apr|April|May|Jun|June|Jul|July|Aug|August|Sep|Sept|September|Oct|October|Nov|November|Dec|December)\.?\s+\d{1,2},?\s+\d{4})\b/i,
	account_number: /\b(?:account|acct|routing)\s*(?:number|no\.?|#)?\s*[:#=]?\s*\d[ \d-]{5,24}\d\b/i,
	secret:
		/\b(?:password|passwd|pwd|secret|token|access[_ -]?token|refresh[_ -]?token|api[_ -]?secret)\s*[:=]\s*['"]?[A-Za-z0-9_/+=:-]{8,}['"]?/i,
};

export function globalPiiPattern(category: PiiCategory): RegExp {
	const pattern = CATEGORY_PATTERNS[category];

	return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
}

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

export function isLikelyCreditCard(candidate: string): boolean {
	const digits = candidate.replace(/\D/g, "");

	if (digits.length < 13 || digits.length > 19) return false;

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
