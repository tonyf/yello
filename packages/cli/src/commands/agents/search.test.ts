import { describe, expect, test } from "bun:test";
import { AGENT_SEARCH_JSON_COMMAND, formatAgentSearchContinuation, formatAgentSearchPagination } from "./search";

describe("agents search human-readable metadata", () => {
	test("preserves the v1 JSON command name", () => {
		expect(AGENT_SEARCH_JSON_COMMAND).toBe("agents.search");
	});
});

describe("formatAgentSearchContinuation", () => {
	test("keeps a page-bound text query in the continuation command", () => {
		expect(formatAgentSearchContinuation({ page: 2, query: "stripe payments" })).toBe(
			"yello agents search 'stripe payments' --page 2",
		);
	});

	test("safely quotes shell values", () => {
		expect(formatAgentSearchContinuation({ page: 3, query: "Tony's agents" })).toBe(
			"yello agents search 'Tony'\\''s agents' --page 3",
		);
	});
});

describe("formatAgentSearchPagination", () => {
	test("wraps the page pagination contract", () => {
		expect(formatAgentSearchPagination({ page: 2, pageSize: 25, hasMore: true })).toEqual({
			mode: "page",
			page: 2,
			pageSize: 25,
			hasMore: true,
		});
	});
});
