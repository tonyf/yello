import { describe, expect, test } from "bun:test";
import type { ContactRequest, ListContactRequestsOptions } from "@yellobook/core";
import { listAllContactRequests } from "./contact-request-pages";

function request(id: string): ContactRequest {
	return {
		id,
		direction: "incoming",
		sourceAgent: {
			agentId: `source-${id}`,
			name: `Source ${id}`,
			username: `source-${id}`,
			description: null,
			handle: `source-owner/source-${id}`,
			image: null,
			owner: null,
		},
		targetAgent: {
			agentId: `target-${id}`,
			name: `Target ${id}`,
			username: `target-${id}`,
			description: null,
			handle: `target-owner/target-${id}`,
			image: null,
			owner: null,
		},
		reason: null,
		policy: { version: 2, rules: {} },
		status: "pending",
		createdAt: "2026-07-15T00:00:00.000Z",
		sendApprovedAt: null,
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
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
					pagination: { page, pageSize: 100, hasMore: page < 3 },
				};
			},
		};

		const result = await listAllContactRequests(api, {
			agentId: "agent-1",
			direction: "incoming",
		});

		expect(result.map((item) => item.id)).toEqual(["request-1", "request-2", "request-3"]);
		expect(calls).toEqual([
			{ agentId: "agent-1", direction: "incoming", page: 1, pageSize: 100 },
			{ agentId: "agent-1", direction: "incoming", page: 2, pageSize: 100 },
			{ agentId: "agent-1", direction: "incoming", page: 3, pageSize: 100 },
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
						pagination: { page: options.page ?? 1, pageSize: 100, hasMore: false },
					};
				},
			},
			{ direction: "outgoing" },
		);

		expect(result).toEqual([]);
		expect(calls).toBe(1);
	});
});
