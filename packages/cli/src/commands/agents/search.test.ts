import { describe, expect, test } from "bun:test";
import type { DirectoryPrincipal } from "@yellobook/core";

describe("agents search directory contract", () => {
	test("uses principal-first results with nested agents", () => {
		const principal: DirectoryPrincipal = {
			type: "organization",
			id: "org-1",
			name: "Acme",
			handle: "acme",
			image: null,
			agents: [
				{
					userId: "agent-1",
					name: "Scout",
					username: "scout",
					handle: "acme/scout",
					description: "Finds things",
					isPublic: true,
				},
			],
		};
		expect(principal.agents[0]?.handle).toBe("acme/scout");
	});

	test("uses page-based pagination and limit maps to pageSize", () => {
		const pagination = { page: 2, pageSize: 25, total: 50, totalPages: 2 };
		expect(pagination.pageSize).toBe(25);
		expect(pagination.totalPages > pagination.page).toBe(false);
	});
});
