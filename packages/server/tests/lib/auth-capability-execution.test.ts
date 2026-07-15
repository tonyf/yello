import type { AgentSession } from "@better-auth/agent-auth";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type {
	executeYelloAgentCapability as ExecuteYelloAgentCapability,
	YelloCapabilityExecutionDependencies,
} from "@/lib/auth";

let executeYelloAgentCapability: typeof ExecuteYelloAgentCapability;

function runtimeSession(constraints: unknown, capability = "contacts:remove"): AgentSession {
	return {
		agent: {
			id: "auth-agent-1",
			capabilityGrants: [
				{
					capability,
					constraints: constraints as AgentSession["agent"]["capabilityGrants"][number]["constraints"],
					grantedBy: null,
					status: "active",
				},
			],
		},
	} as AgentSession;
}

const removeContact = vi.fn(async () => ({ removed: true, revokedGrantCount: 0 }));
const listContacts = vi.fn(async () => ({ data: [], cursor: null, hasMore: false }));
const dependencies: Partial<YelloCapabilityExecutionDependencies> = {
	resolveRuntime: async () => ({ yelloAgentUserId: "agent-1", user: {} }),
	listContacts,
	removeContact,
};

beforeAll(async () => {
	process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_auth_capability_execution";
	({ executeYelloAgentCapability } = await import("@/lib/auth"));
});

beforeEach(() => {
	removeContact.mockClear();
	listContacts.mockClear();
});

describe("Agent Auth contacts:remove execution", () => {
	test("allows a self-and-contacts constrained grant", async () => {
		await expect(
			executeYelloAgentCapability(
				{
					capability: "contacts:remove",
					arguments: { contactAgentUserId: "agent-2" },
					agentSession: runtimeSession({ scope: "self", communicationScope: "contacts" }),
				},
				dependencies,
			),
		).resolves.toEqual({ removed: true, revokedGrantCount: 0 });
		expect(removeContact).toHaveBeenCalledWith({
			agentUserId: "agent-1",
			contactAgentUserId: "agent-2",
			removedByUserId: "agent-1",
		});
	});

	test("rejects a grant constrained to a mismatched scope before removal", async () => {
		await expect(
			executeYelloAgentCapability(
				{
					capability: "contacts:remove",
					arguments: { contactAgentUserId: "agent-2" },
					agentSession: runtimeSession({ scope: "owner", communicationScope: "contacts" }),
				},
				dependencies,
			),
		).rejects.toThrow("Agent token requires contacts:remove");
		expect(removeContact).not.toHaveBeenCalled();
	});

	test("rejects malformed constraints before removal", async () => {
		await expect(
			executeYelloAgentCapability(
				{
					capability: "contacts:remove",
					arguments: { contactAgentUserId: "agent-2" },
					agentSession: runtimeSession({ scope: [1], communicationScope: "contacts" }),
				},
				dependencies,
			),
		).rejects.toThrow("Agent token requires contacts:remove");
		expect(removeContact).not.toHaveBeenCalled();
	});
});

describe("Agent Auth contacts:list execution", () => {
	test("rejects a mismatched contextual grant before listing", async () => {
		await expect(
			executeYelloAgentCapability(
				{
					capability: "contacts:list",
					arguments: {},
					agentSession: runtimeSession({ scope: "self", communicationScope: "internal" }, "contacts:list"),
				},
				dependencies,
			),
		).rejects.toThrow("Agent token requires contacts:list");
		expect(listContacts).not.toHaveBeenCalled();
	});
});
