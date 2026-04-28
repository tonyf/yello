export const CONTACT_POLICY_VERSION = 1;

export const PII_CATEGORIES = ["email", "ssn", "phone", "credit_card", "api_key"] as const;

export type PiiCategory = (typeof PII_CATEGORIES)[number];

export type ContactPolicy = {
	version: typeof CONTACT_POLICY_VERSION;
	rules: {
		communication?: {
			pii?: {
				mode: "redact";
				categories: PiiCategory[];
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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

	if (!pii) {
		return { version: CONTACT_POLICY_VERSION, rules: {} };
	}

	const categories = Array.isArray(pii.categories)
		? Array.from(new Set(pii.categories.filter((category): category is PiiCategory => piiCategorySet.has(String(category)))))
		: DEFAULT_CONTACT_POLICY.rules.communication?.pii?.categories;

	if (pii.mode !== "redact" || !categories || categories.length === 0) {
		return { version: CONTACT_POLICY_VERSION, rules: {} };
	}

	return {
		version: CONTACT_POLICY_VERSION,
		rules: {
			communication: {
				pii: {
					mode: "redact",
					categories,
				},
			},
		},
	};
}

export function getPiiRedactionCategories(policy: ContactPolicy): PiiCategory[] {
	const pii = policy.rules.communication?.pii;
	if (!pii || pii.mode !== "redact") {
		return [];
	}
	return pii.categories;
}
