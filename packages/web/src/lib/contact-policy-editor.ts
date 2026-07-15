import { PII_CATEGORIES, type PiiCategory, type PiiMode, type PiiModes } from "@yellobook/core/contracts";

/**
 * The approval UI edits only the redaction subset. Modes it cannot represent
 * (notably ask and deny) must survive unless the user explicitly replaces that
 * category with redact.
 */
export function mergeRedactionCategories(
	categories: readonly PiiCategory[],
	existingModes: PiiModes | undefined,
): Record<PiiCategory, PiiMode> {
	const redactCategories = new Set(categories);
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => {
			if (redactCategories.has(category)) return [category, "redact"];
			const existingMode = existingModes?.[category];
			return [category, existingMode === "redact" ? "allow" : (existingMode ?? "allow")];
		}),
	) as Record<PiiCategory, PiiMode>;
}
