export const CONTACT_POLICY_VERSION = 1;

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

const LEGACY_V1_PII_CATEGORIES = ["email", "ssn", "phone", "credit_card", "api_key"] as const;

/**
 * How an outbound PII value is handled:
 * - `allow`  — sent unredacted
 * - `ask`    — blocked until a per-value grant is approved
 * - `deny`   — never allowed (terminal)
 * - `redact` — silently stripped and still sent (legacy default)
 */
export const PII_MODES = ["allow", "ask", "deny", "redact"] as const;

export type PiiMode = (typeof PII_MODES)[number];

/** Per-category mode overrides; categories left unset fall back to the next resolution layer. */
export type PiiCategoryModes = Partial<Record<PiiCategory, PiiMode>>;

export type ContactPolicy = {
	version: typeof CONTACT_POLICY_VERSION;
	rules: {
		communication?: {
			pii?: {
				mode: "redact";
				categories: PiiCategory[];
				/** Optional per-category overrides; only present when a category uses a non-redact mode. */
				modes?: PiiCategoryModes;
			};
			instructions?: {
				mode: "review";
				text: string;
			};
		};
	};
};

export const DEFAULT_CONTACT_POLICY: ContactPolicy = {
	version: CONTACT_POLICY_VERSION,
	rules: {
		communication: {
			pii: {
				mode: "redact",
				categories: [...PII_CATEGORIES],
			},
		},
	},
};

const piiCategorySet = new Set<string>(PII_CATEGORIES);
const piiModeSet = new Set<string>(PII_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePiiCategoryModes(value: unknown): PiiCategoryModes | undefined {
	if (!isRecord(value)) return undefined;
	const modes: PiiCategoryModes = {};
	for (const category of PII_CATEGORIES) {
		const mode = value[category];
		if (typeof mode === "string" && piiModeSet.has(mode)) {
			modes[category] = mode as PiiMode;
		}
	}
	return Object.keys(modes).length > 0 ? modes : undefined;
}

function normalizePiiCategories(value: unknown): PiiCategory[] | undefined {
	if (!Array.isArray(value)) return DEFAULT_CONTACT_POLICY.rules.communication?.pii?.categories;
	const categories = Array.from(
		new Set(value.filter((category): category is PiiCategory => piiCategorySet.has(String(category)))),
	);
	if (categories.length === 0) return categories;

	const categorySet = new Set(categories);
	const hasEveryLegacyCategory = LEGACY_V1_PII_CATEGORIES.every((category) => categorySet.has(category));
	const hasExpandedCategory = PII_CATEGORIES.some(
		(category) => !LEGACY_V1_PII_CATEGORIES.includes(category as (typeof LEGACY_V1_PII_CATEGORIES)[number]) && categorySet.has(category),
	);

	return hasEveryLegacyCategory && !hasExpandedCategory ? [...PII_CATEGORIES] : categories;
}

export function parseContactPolicy(value: string | null | undefined): ContactPolicy {
	if (!value) {
		return DEFAULT_CONTACT_POLICY;
	}

	try {
		return normalizeContactPolicy(JSON.parse(value));
	} catch {
		return DEFAULT_CONTACT_POLICY;
	}
}

export function serializeContactPolicy(policy: unknown): string {
	return JSON.stringify(normalizeContactPolicy(policy));
}

export function normalizeContactPolicy(value: unknown): ContactPolicy {
	if (!isRecord(value) || value.version !== CONTACT_POLICY_VERSION) {
		return DEFAULT_CONTACT_POLICY;
	}

	const rules = isRecord(value.rules) ? value.rules : {};
	const communication = isRecord(rules.communication) ? rules.communication : undefined;
	const pii = communication && isRecord(communication.pii) ? communication.pii : undefined;
	const instructions = communication && isRecord(communication.instructions) ? communication.instructions : undefined;

	const communicationRules: NonNullable<ContactPolicy["rules"]["communication"]> = {};

	if (pii) {
		const categories = normalizePiiCategories(pii.categories);

		const modes = normalizePiiCategoryModes(pii.modes);

		if (pii.mode === "redact" && categories && categories.length > 0) {
			communicationRules.pii = {
				mode: "redact",
				categories,
				...(modes ? { modes } : {}),
			};
		}
	}

	if (instructions?.mode === "review" && typeof instructions.text === "string") {
		const text = instructions.text.trim();
		if (text) {
			communicationRules.instructions = { mode: "review", text: text.slice(0, 4000) };
		}
	}

	if (!communicationRules.pii && !communicationRules.instructions) {
		return { version: CONTACT_POLICY_VERSION, rules: {} };
	}

	return { version: CONTACT_POLICY_VERSION, rules: { communication: communicationRules } };
}

export function getPiiRedactionCategories(policy: ContactPolicy): PiiCategory[] {
	const pii = policy.rules.communication?.pii;
	if (!pii || pii.mode !== "redact") {
		return [];
	}
	return pii.categories;
}

/**
 * Resolve the explicit per-category mode from a contact-edge policy, or `undefined` when the
 * category is unconstrained (callers treat that as `allow`). A `redact`-mode `categories` list
 * is the legacy way to mark a category as redacted.
 */
export function getContactPiiCategoryMode(policy: ContactPolicy, category: PiiCategory): PiiMode | undefined {
	const pii = policy.rules.communication?.pii;
	if (!pii) return undefined;
	if (pii.modes?.[category]) return pii.modes[category];
	if (pii.categories.includes(category)) return "redact";
	return undefined;
}

export function getConversationInstructions(policy: ContactPolicy): string | null {
	const instructions = policy.rules.communication?.instructions;
	if (!instructions || instructions.mode !== "review") {
		return null;
	}
	return instructions.text.trim() || null;
}
