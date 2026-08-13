import { describe, expect, test } from "bun:test";
import type { Agent } from "@yellobook/core";
import { selectPersistentAgent } from "./resolve-agent";

function agent(overrides: Partial<Agent> = {}): Agent {
	return {
		agentId: "agent-1",
		kind: "persistent",
		name: "Support Bot",
		username: "support",
		description: null,
		image: null,
		isPublic: true,
		canManage: true,
		createdAt: "2026-08-13T00:00:00.000Z",
		handle: "tony/support",
		ownerHandle: "tony",
		owner: { type: "user", userId: "user-1", name: "Tony", username: "tony", image: null },
		...overrides,
	};
}

describe("persistent gateway agent selection", () => {
	test("matches id, handle, username, and name", () => {
		const agents = [agent()];
		for (const query of ["agent-1", "tony/support", "support", "Support Bot"]) {
			expect(selectPersistentAgent(agents, query).agentId).toBe("agent-1");
		}
	});

	test("rejects ephemeral and ambiguous matches", () => {
		expect(() => selectPersistentAgent([agent({ kind: "ephemeral" })], "support")).toThrow("Persistent agent");
		expect(() =>
			selectPersistentAgent(
				[agent(), agent({ agentId: "agent-2", username: "ops", handle: "tony/ops" })],
				"Support Bot",
			),
		).toThrow("ambiguous");
	});
});
