import { DEFAULT_PII_MODES, PII_CATEGORIES, type PiiCategory, type PiiMode } from "@yellobook/server/pii";
import type { ConnectionPolicy } from "@/lib/api-types";

export function connectionPolicyModes(policy: ConnectionPolicy): Record<PiiCategory, PiiMode> {
	const modes = policy.rules?.communication?.pii?.modes;
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [category, modes?.[category] ?? DEFAULT_PII_MODES[category]]),
	) as Record<PiiCategory, PiiMode>;
}

export function redactionCategoriesFromPolicy(policy: ConnectionPolicy): PiiCategory[] {
	const modes = connectionPolicyModes(policy);
	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}
