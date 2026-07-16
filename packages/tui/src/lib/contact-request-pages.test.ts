import { describe, expect, test } from "bun:test";
import type { ContactRequest, ListContactRequestsOptions } from "@yellobook/core";
import { listAllContactRequests } from "./contact-request-pages";

function request(id: string): ContactRequest {
	return {
		id,
		direction: "incoming",
		sourceAgent: {
			userId: `source-${id}`,
			name: `Source ${id}`,
			username: `source-${id}`,
			ownerHandle: "source-owner",
			image: null,
			owner: null,
		},
		targetAgent: {
			userId: `target-${id}`,
			name: `Target ${id}`,
			username: `target-${id}`,
			ownerHandle: "target-owner",
			image: null,
			owner: null,
		},
		reason: null,
		policy: { version: 2, rules: {} },
		status: "pending",
		createdAt: "2026-07-15T00:00:00.000Z",
		respondedAt: null,
		removedAt: null,
	};
}

describe("listAllContactRequests", () => {
	test("walks every page and preserves direction and source scope", async () => {
		const calls: ListContactRequestsOptions[] = [];
		const api = {
			async listContactRequestPage(options: ListContactRequestsOptions) {
				calls.push(options);
				const page = options.page ?? 1;
				return {
					data: [request(`request-${page}`)],
					pagination: { page, pageSize: 100, total: 201, totalPages: 3 },
					scope: { type: "agent" as const, agentUserId: "agent-1" },
				};
			},
		};

		const result = await listAllContactRequests(api, {
			agentUserId: "agent-1",
			direction: "incoming",
		});

		expect(result.map((item) => item.id)).toEqual(["request-1", "request-2", "request-3"]);
		expect(calls).toEqual([
			{ agentUserId: "agent-1", direction: "incoming", page: 1, pageSize: 100 },
			{ agentUserId: "agent-1", direction: "incoming", page: 2, pageSize: 100 },
			{ agentUserId: "agent-1", direction: "incoming", page: 3, pageSize: 100 },
		]);
	});

	test("stops after the first empty collection page", async () => {
		let calls = 0;
		const result = await listAllContactRequests(
			{
				async listContactRequestPage(options) {
					calls += 1;
					return {
						data: [],
						pagination: { page: options.page ?? 1, pageSize: 100, total: 0, totalPages: 0 },
						scope: { type: "managed_agents" as const, agentUserIds: [] },
					};
				},
			},
			{ direction: "outgoing" },
		);

		expect(result).toEqual([]);
		expect(calls).toBe(1);
	});
});
