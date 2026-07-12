/**
 * Canonical PII taxonomy, modes, deterministic detection patterns, and
 * placeholders — the single source of truth required by the PII Redaction
 * Spec (docs/pii-redaction-spec.md §2, §6). The server sanitizer and the
 * CLI/TUI local regex stage both import this module; divergent copies are a
 * spec violation.
 *
 * This module must stay dependency-free (no node builtins, no Bun globals):
 * it is imported by the server, the CLI/TUI, and tests alike.
 */

export const PII_CATEGORIES = [
	"email",
	"ssn",
	"phone",
	"credit_card",
	"api_key",
	"person",
	"address",
	"date",
	"url",
	"account_number",
	"secret",
] as const;

export type PiiCategory = (typeof PII_CATEGORIES)[number];

export const PII_MODES = ["allow", "ask", "deny", "redact"] as const;

export type PiiMode = (typeof PII_MODES)[number];

/** Per-category mode overrides; categories left unset fall back to defaults. */
export type PiiModes = Partial<Record<PiiCategory, PiiMode>>;

/**
 * Tier 1 (spec §2): deterministic server detection, all four modes are sound.
 */
export const DETERMINISTIC_PII_CATEGORIES = [
	"email",
	"ssn",
	"phone",
	"credit_card",
	"api_key",
	"url",
	"account_number",
	"secret",
] as const satisfies readonly PiiCategory[];

/**
 * Tier 2 (spec §2): model-only categories. Server detection is best-effort
 * heuristics, so `ask`/`deny` are not offered — allowed modes: allow | redact.
 */
export const MODEL_ONLY_PII_CATEGORIES = ["person", "address", "date"] as const satisfies readonly PiiCategory[];

const MODEL_ONLY_SET: ReadonlySet<PiiCategory> = new Set(MODEL_ONLY_PII_CATEGORIES);

/** The modes a category may be set to (spec §2). */
export function piiModesForCategory(category: PiiCategory): readonly PiiMode[] {
	return MODEL_ONLY_SET.has(category) ? (["allow", "redact"] as const) : PII_MODES;
}

export function isModelOnlyPiiCategory(category: PiiCategory): boolean {
	return MODEL_ONLY_SET.has(category);
}

/**
 * Default per-category modes (spec §2): credential-like and legacy categories
 * redact; everyday chat content (urls, dates, names, addresses) is allowed.
 */
export const DEFAULT_PII_MODES: Record<PiiCategory, PiiMode> = {
	email: "redact",
	ssn: "redact",
	phone: "redact",
	credit_card: "redact",
	api_key: "redact",
	person: "allow",
	address: "allow",
	date: "allow",
	url: "allow",
	account_number: "redact",
	secret: "redact",
};

/**
 * Deterministic detection patterns (spec §6). Stored without the `g` flag —
 * callers that iterate matches construct a global copy via
 * `globalPiiPattern`. Tier-2 entries are best-effort heuristics and must not
 * be used for ask/deny gating.
 */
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

/** A fresh global copy of a category pattern, for matchAll-style iteration. */
export function globalPiiPattern(category: PiiCategory): RegExp {
	const pattern = CATEGORY_PATTERNS[category];
	return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
}

/** One placeholder format everywhere (spec §2); the server's historical labels. */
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

/** Luhn validation keeps long numeric IDs from being redacted as payment cards. */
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
