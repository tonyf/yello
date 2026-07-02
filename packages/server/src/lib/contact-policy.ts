import {
	DEFAULT_PII_MODES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
	type PiiMode,
	type PiiModes,
	piiModesForCategory,
} from "@yellobook/core/pii-patterns";

export type { PiiCategory, PiiMode };
export { DEFAULT_PII_MODES, isModelOnlyPiiCategory, PII_CATEGORIES, PII_MODES, piiModesForCategory };

export const CONTACT_POLICY_VERSION = 2;

/** Per-category mode overrides; categories left unset fall back to the next resolution layer. */
export type PiiCategoryModes = PiiModes;

export type ContactPolicy = {
	version: typeof CONTACT_POLICY_VERSION;
	rules: {
		communication?: {
			pii?: {
				modes: Record<PiiCategory, PiiMode>;
			};
			instructions?: {
				mode: "review";
				text: string;
			};
		};
	};
};

type ContactPolicyCommunication = NonNullable<ContactPolicy["rules"]["communication"]>;
type ContactPolicyPii = NonNullable<ContactPolicyCommunication["pii"]>;

export const DEFAULT_CONTACT_POLICY: ContactPolicy = {
	version: CONTACT_POLICY_VERSION,
	rules: {
		communication: {
			pii: {
				modes: DEFAULT_PII_MODES,
			},
		},
	},
};

const piiCategorySet = new Set<string>(PII_CATEGORIES);
const piiModeSet = new Set<string>(PII_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPiiCategory(value: unknown): value is PiiCategory {
	return typeof value === "string" && piiCategorySet.has(value);
}

function isPiiMode(value: unknown): value is PiiMode {
	return typeof value === "string" && piiModeSet.has(value);
}

function normalizePiiMode(category: PiiCategory, value: unknown): PiiMode | undefined {
	if (!isPiiMode(value)) return undefined;
	return piiModesForCategory(category).includes(value) ? value : DEFAULT_PII_MODES[category];
}

function normalizePiiModes(value: unknown, base: Record<PiiCategory, PiiMode>): Record<PiiCategory, PiiMode> {
	const modes: Record<PiiCategory, PiiMode> = { ...base };
	if (!isRecord(value)) return modes;
	for (const category of PII_CATEGORIES) {
		const mode = normalizePiiMode(category, value[category]);
		if (mode) modes[category] = mode;
	}
	return modes;
}

function normalizeInstructions(value: unknown): ContactPolicyCommunication {
	if (!isRecord(value) || value.mode !== "review" || typeof value.text !== "string") return {};
	const text = value.text.trim();
	return text ? { instructions: { mode: "review", text: text.slice(0, 4000) } } : {};
}

/** The categories a v1 policy could express; its `categories` array was their complete redact set. */
const LEGACY_V1_PII_CATEGORIES: readonly PiiCategory[] = ["email", "ssn", "phone", "credit_card", "api_key"];

function normalizeV1Pii(value: Record<string, unknown>): ContactPolicyPii {
	// Preserve v1 resolution semantics for the categories v1 could express: listed
	// meant redact, absent meant allow. Only the categories v1 never knew about
	// take the spec defaults.
	const base: Record<PiiCategory, PiiMode> = { ...DEFAULT_PII_MODES };
	for (const category of LEGACY_V1_PII_CATEGORIES) {
		base[category] = "allow";
	}
	if (Array.isArray(value.categories)) {
		for (const category of value.categories) {
			if (isPiiCategory(category)) base[category] = "redact";
		}
	}
	return { modes: normalizePiiModes(value.modes, base) };
}

function normalizeCommunication(value: unknown, version: 1 | 2): ContactPolicyCommunication | undefined {
	if (!isRecord(value)) return undefined;

	const communicationRules: ContactPolicyCommunication = {};
	const pii = isRecord(value.pii) ? value.pii : undefined;
	const instructions = normalizeInstructions(value.instructions);

	if (pii) {
		communicationRules.pii =
			version === 1 ? normalizeV1Pii(pii) : { modes: normalizePiiModes(pii.modes, DEFAULT_PII_MODES) };
	}
	if (instructions.instructions) {
		communicationRules.instructions = instructions.instructions;
	}

	return communicationRules.pii || communicationRules.instructions ? communicationRules : undefined;
}

function normalizeVersionedContactPolicy(value: Record<string, unknown>, version: 1 | 2): ContactPolicy {
	const rules = isRecord(value.rules) ? value.rules : {};
	const communication = normalizeCommunication(rules.communication, version);
	return communication
		? { version: CONTACT_POLICY_VERSION, rules: { communication } }
		: { version: CONTACT_POLICY_VERSION, rules: {} };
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
	if (!isRecord(value)) {
		return DEFAULT_CONTACT_POLICY;
	}
	if (value.version === 2) {
		return normalizeVersionedContactPolicy(value, 2);
	}
	if (value.version === 1) {
		return normalizeVersionedContactPolicy(value, 1);
	}
	return DEFAULT_CONTACT_POLICY;
}

export function getPiiRedactionCategories(policy: ContactPolicy): PiiCategory[] {
	const modes = policy.rules.communication?.pii?.modes;
	if (!modes) return [];
	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}

export function getContactPiiCategoryMode(policy: ContactPolicy, category: PiiCategory): PiiMode | undefined {
	return policy.rules.communication?.pii?.modes[category];
}

export function getConversationInstructions(policy: ContactPolicy): string | null {
	const instructions = policy.rules.communication?.instructions;
	if (!instructions || instructions.mode !== "review") {
		return null;
	}
	return instructions.text.trim() || null;
}
