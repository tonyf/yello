/** Browser-safe PII policy and token grammar. Detection and presentation remain consumer-owned. */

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

export type PiiModes = Partial<Record<PiiCategory, PiiMode>>;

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

export const MODEL_ONLY_PII_CATEGORIES = ["person", "address", "date"] as const satisfies readonly PiiCategory[];

const MODEL_ONLY_SET: ReadonlySet<PiiCategory> = new Set(MODEL_ONLY_PII_CATEGORIES);

export function piiModesForCategory(category: PiiCategory): readonly PiiMode[] {
	return MODEL_ONLY_SET.has(category) ? (["allow", "redact"] as const) : PII_MODES;
}

export function isModelOnlyPiiCategory(category: PiiCategory): boolean {
	return MODEL_ONLY_SET.has(category);
}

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

export const PII_REVEAL_ID_SOURCE = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

export const PII_REVEAL_TOKEN_SOURCE = `\\[\\[pii:(${PII_REVEAL_ID_SOURCE})\\]\\]`;

export function createPiiRevealTokenPattern(): RegExp {
	return new RegExp(PII_REVEAL_TOKEN_SOURCE, "g");
}

export function extractPiiRevealTokenIds(content: string): string[] {
	if (!content.includes("[[pii:")) return [];
	const ids: string[] = [];

	for (const match of content.matchAll(createPiiRevealTokenPattern())) {
		const id = match[1];

		if (id && !ids.includes(id)) ids.push(id);
	}

	return ids;
}
