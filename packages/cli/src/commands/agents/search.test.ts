import { describe, expect, test } from "bun:test";
import { formatAgentSearchContinuation } from "./search";

describe("formatAgentSearchContinuation", () => {
	test("keeps a cursor-bound text query in the continuation command", () => {
		expect(formatAgentSearchContinuation({ cursor: "next-token", query: "stripe payments" })).toBe(
			"yello agents search 'stripe payments' --cursor 'next-token'",
		);
	});

	test("keeps the explicit acting agent and safely quotes shell values", () => {
		expect(
			formatAgentSearchContinuation({
				cursor: "next token",
				query: "Tony's agents",
				actingAgent: "acme/search bot",
			}),
		).toBe("yello agents search 'Tony'\\''s agents' --as 'acme/search bot' --cursor 'next token'");
	});
});
