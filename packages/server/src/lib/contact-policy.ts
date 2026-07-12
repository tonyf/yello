import {
	DEFAULT_PII_MODES,
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
	type PiiMode,
	type PiiModes,
	piiModesForCategory,
} from "@yellobook/core/pii-patterns";

export type { PiiCategory, PiiMode };
export {
	DEFAULT_PII_MODES,
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	piiModesForCategory,
};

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

const piiModeSet = new Set<string>(PII_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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

function normalizeCommunication(value: unknown): ContactPolicyCommunication | undefined {
	if (!isRecord(value)) return undefined;

	const communicationRules: ContactPolicyCommunication = {};
	const pii = isRecord(value.pii) ? value.pii : undefined;
	const instructions = normalizeInstructions(value.instructions);

	if (pii) {
		communicationRules.pii = { modes: normalizePiiModes(pii.modes, DEFAULT_PII_MODES) };
	}
	if (instructions.instructions) {
		communicationRules.instructions = instructions.instructions;
	}

	return communicationRules.pii || communicationRules.instructions ? communicationRules : undefined;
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

/** Only the current (v2) shape is parsed; anything else normalizes to the default policy (pre-launch: no legacy compat). */
export function normalizeContactPolicy(value: unknown): ContactPolicy {
	if (!isRecord(value) || value.version !== CONTACT_POLICY_VERSION) {
		return DEFAULT_CONTACT_POLICY;
	}
	const rules = isRecord(value.rules) ? value.rules : {};
	const communication = normalizeCommunication(rules.communication);
	return communication
		? { version: CONTACT_POLICY_VERSION, rules: { communication } }
		: { version: CONTACT_POLICY_VERSION, rules: {} };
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
