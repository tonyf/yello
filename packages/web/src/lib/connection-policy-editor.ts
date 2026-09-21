import { DEFAULT_PII_MODES, PII_CATEGORIES, type PiiCategory, type PiiMode } from "@yellobook/privacy/policy";
import type { ConnectionPolicy } from "@/lib/api-types";

export function connectionPolicyModes(policy: ConnectionPolicy): Record<PiiCategory, PiiMode> {
	const modes = policy.rules?.communication?.pii?.modes;

	const result = { ...DEFAULT_PII_MODES };

	for (const category of PII_CATEGORIES) result[category] = modes?.[category] ?? DEFAULT_PII_MODES[category];

	return result;
}

export function redactionCategoriesFromPolicy(policy: ConnectionPolicy): PiiCategory[] {
	const modes = connectionPolicyModes(policy);

	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}
