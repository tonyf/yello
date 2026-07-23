/**
 * Canonical agent capability list, mirrored in packages/core/src/api.ts.
 * Dependency-free so schemas and tests can import it without pulling in Better Auth.
 */
export { YELLO_AGENT_CAPABILITIES, type YelloAgentCapability } from "@yellobook/core/contracts";

import { YELLO_AGENT_CAPABILITIES, type YelloAgentCapability } from "@yellobook/core/contracts";

export function isYelloAgentCapability(value: unknown): value is YelloAgentCapability {
	return typeof value === "string" && (YELLO_AGENT_CAPABILITIES as readonly string[]).includes(value);
}

/** Parse a capability list from untrusted storage (API key metadata); unknown entries are dropped. */
export function parseStoredCapabilities(value: unknown): YelloAgentCapability[] {
	if (!Array.isArray(value)) return [];
	return Array.from(new Set(value.filter(isYelloAgentCapability)));
}
