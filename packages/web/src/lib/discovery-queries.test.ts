import { describe, expect, it } from "vitest";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { manageableOwnerAgents } from "./discovery-queries";
import { queryKeys } from "./queries";

describe("relationship query cache scopes", () => {
	it("isolates connection results by viewer", () => {
		expect(queryKeys.connections.list("viewer-a", "hello")).not.toEqual(
			queryKeys.connections.list("viewer-b", "hello"),
		);
	});

	it("isolates connection pagination sizes used by the page and chat picker", () => {
		expect(queryKeys.connections.list("viewer-a", "", 24)).not.toEqual(
			queryKeys.connections.list("viewer-a", "", 100),
		);
	});

	it("includes the viewer in request history keys", () => {
		expect(queryKeys.connectionRequests.list("incoming", "viewer-a")).not.toEqual(
			queryKeys.connectionRequests.list("incoming", "viewer-b"),
		);
	});

	it("offers every raw owned profile as a same-owner chat sender", () => {
		const agent: OwnerScopeAgent = {
			agentId: "public-agent",
			name: "Public agent",
			username: "public-agent",
			description: null,
			image: null,
			kind: "persistent",
			lastActiveAt: null,
			visibility: "public",
			organizationId: null,
		};
		expect(manageableOwnerAgents([agent, { ...agent, agentId: "private-agent", visibility: "private" }])).toEqual([
			agent,
			{ ...agent, agentId: "private-agent", visibility: "private" },
		]);
	});
});
