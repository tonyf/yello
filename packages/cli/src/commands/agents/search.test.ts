import { describe, expect, test } from "bun:test";
import { formatAgentSearchContinuation, formatAgentSearchPagination, resolveDirectorySourceAgent } from "./search";

function runtime(
	mode: "human" | "agent",
	agents: Array<{ userId: string; handle: string; name: string; canManage: boolean }> = [],
) {
	return {
		mode,
		user: { id: mode === "agent" ? "agent-self" : "human-1" },
		api: { listOwnerScopeAgents: async () => agents },
	} as never;
}

describe("resolveDirectorySourceAgent", () => {
	test("uses the only manageable agent for a human directory search", async () => {
		await expect(
			resolveDirectorySourceAgent(
				runtime("human", [{ userId: "agent-1", handle: "owner/one", name: "One", canManage: true }]),
			),
		).resolves.toBe("agent-1");
	});

	test("requires --as when a human manages multiple agents", async () => {
		const human = runtime("human", [
			{ userId: "agent-1", handle: "owner/one", name: "One", canManage: true },
			{ userId: "agent-2", handle: "owner/two", name: "Two", canManage: true },
		]);
		await expect(resolveDirectorySourceAgent(human)).rejects.toThrow("pass --as");
		await expect(resolveDirectorySourceAgent(human, "owner/two")).resolves.toBe("agent-2");
	});

	test("keeps agent authentication self-scoped without loading inventory", async () => {
		await expect(resolveDirectorySourceAgent(runtime("agent"))).resolves.toBe("agent-self");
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
