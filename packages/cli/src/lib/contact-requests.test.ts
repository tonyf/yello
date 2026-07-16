import { describe, expect, test } from "bun:test";
import { listAllContactRequests } from "./contact-requests";

describe("listAllContactRequests", () => {
	test("walks every server page without dropping later requests", async () => {
		const pages: number[] = [];
		const requests = await listAllContactRequests(
			{
				listContactRequestPage: async ({ page }: { page?: number }) => {
					pages.push(page ?? 0);
					return {
						data: [{ id: `request-${page}` }],
						pagination: { page: page ?? 1, pageSize: 100, total: 3, totalPages: 3 },
						scope: { type: "agent", agentUserId: "agent-1" },
					} as never;
				},
			} as never,
			{ direction: "incoming" },
		);

		expect(pages).toEqual([1, 2, 3]);
		expect(requests.map((request) => request.id)).toEqual(["request-1", "request-2", "request-3"]);
	});
});
