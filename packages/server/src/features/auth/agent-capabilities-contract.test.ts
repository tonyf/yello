import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import { describe, expect, it, vi } from "vitest";

vi.mock("@server/features/agents/agent-profile-lifecycle", () => ({
	applyAgentProfileLifecycle: vi.fn(),
}));

import { CAPABILITIES } from "./agents";

describe("Agent Auth capability contract", () => {
	it("matches the shared capability names to the server provider", () => {
		const providerNames = CAPABILITIES.map(({ name }) => name);

		expect(new Set(providerNames).size).toBe(providerNames.length);
		expect([...AGENT_CAPABILITY_NAMES].sort()).toEqual([...providerNames].sort());
	});
});
