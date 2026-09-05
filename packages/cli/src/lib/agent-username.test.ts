import { describe, expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { friendlyAgentUsername, requestedAgentUsername } from "./agent-username";

describe("agent usernames", () => {
	test("generates a friendly username with a uniqueness suffix", () => {
		expect(friendlyAgentUsername(["Coordinator"], "a1b2c3")).toBe("coordinator-a1b2c3");
	});

	test("preserves every flattened child segment within the username limit", () => {
		const username = friendlyAgentUsername(["long-parent-agent", "checkout-investigation", "researcher"], "a1b2c3");

		expect(username).toHaveLength(32);
		expect(username).toBe("long-pa-checkout-research-a1b2c3");
	});

	test("normalizes an explicit username through the shared server contract", () => {
		expect(requestedAgentUsername("  Checkout-Researcher  ")).toBe("checkout-researcher");
		expect(() => requestedAgentUsername("-invalid")).toThrow(CliError);
	});
});
