import { describe, expect, test } from "bun:test";
import type { DirectoryAgentResult } from "@yellobook/core";
import {
	AGENT_SEARCH_JSON_COMMAND,
	directoryResultMetadata,
	formatAgentSearchContinuation,
	formatAgentSearchPagination,
} from "./search";

describe("agents search human-readable metadata", () => {
	test("preserves the v1 JSON command name", () => {
		expect(AGENT_SEARCH_JSON_COMMAND).toBe("agents.search");
	});

	test("includes both visibility and relationship state", () => {
		const result = {
			visibility: "organization_grant",
			relationshipState: "incoming_pending",
		} as DirectoryAgentResult;
		expect(directoryResultMetadata(result)).toBe("shared · incoming pending");
	});
});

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

describe("formatAgentSearchPagination", () => {
	test("preserves the formatVersion 1 cursor pagination wrapper", () => {
		expect(formatAgentSearchPagination({ cursor: "next-token", hasMore: true }, 25)).toEqual({
			mode: "cursor",
			pageSize: 25,
			hasMore: true,
			cursor: "next-token",
		});
	});
});
