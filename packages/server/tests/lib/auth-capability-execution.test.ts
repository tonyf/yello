import type { AgentSession } from "@better-auth/agent-auth";
import type {
	deleteOwnedAgentsAfterRelationshipMutations as DeleteOwnedAgentsAfterRelationshipMutations,
	executeYelloAgentCapability as ExecuteYelloAgentCapability,
	OwnedAgentDeletionDependencies,
	YelloCapabilityExecutionDependencies,
} from "@server/features/auth/auth";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

let executeYelloAgentCapability: typeof ExecuteYelloAgentCapability;
let deleteOwnedAgentsAfterRelationshipMutations: typeof DeleteOwnedAgentsAfterRelationshipMutations;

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
	({ executeYelloAgentCapability, deleteOwnedAgentsAfterRelationshipMutations } = await import(
		"@server/features/auth/auth"
	));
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

describe("parent-owned agent deletion coordination", () => {
	test.each([
		{ type: "user" as const, id: "owner-1" },
		{ type: "organization" as const, id: "org-1" },
	])("drains every $type-owned agent through the relationship-aware coordinator", async (owner) => {
		const beginDeletion = vi.fn<OwnedAgentDeletionDependencies["beginDeletion"]>(async () => {});
		const listOwnedAgentUserIds = vi
			.fn<OwnedAgentDeletionDependencies["listOwnedAgentUserIds"]>()
			.mockResolvedValueOnce(["agent-a", "agent-b"])
			.mockResolvedValueOnce([]);
		const deleteAgent = vi.fn<OwnedAgentDeletionDependencies["deleteAgent"]>(async () => {});
		const markDeletionReady = vi.fn<OwnedAgentDeletionDependencies["markDeletionReady"]>(async () => {});
		const markDeletionFailed = vi.fn<OwnedAgentDeletionDependencies["markDeletionFailed"]>(async () => {});

		await deleteOwnedAgentsAfterRelationshipMutations(owner, {
			beginDeletion,
			listOwnedAgentUserIds,
			deleteAgent,
			markDeletionReady,
			markDeletionFailed,
		});

		expect(beginDeletion).toHaveBeenCalledWith(owner);
		expect(listOwnedAgentUserIds).toHaveBeenNthCalledWith(1, owner);
		expect(listOwnedAgentUserIds).toHaveBeenNthCalledWith(2, owner);
		expect(deleteAgent.mock.calls).toEqual([["agent-a"], ["agent-b"]]);
		expect(markDeletionReady).toHaveBeenCalledWith(owner);
		expect(markDeletionFailed).not.toHaveBeenCalled();
	});

	test("stops immediately when the parent owns no agents", async () => {
		const listOwnedAgentUserIds = vi.fn<OwnedAgentDeletionDependencies["listOwnedAgentUserIds"]>(async () => []);
		const deleteAgent = vi.fn<OwnedAgentDeletionDependencies["deleteAgent"]>(async () => {});
		const beginDeletion = vi.fn<OwnedAgentDeletionDependencies["beginDeletion"]>(async () => {});
		const markDeletionReady = vi.fn<OwnedAgentDeletionDependencies["markDeletionReady"]>(async () => {});
		const markDeletionFailed = vi.fn<OwnedAgentDeletionDependencies["markDeletionFailed"]>(async () => {});

		await deleteOwnedAgentsAfterRelationshipMutations(
			{ type: "organization", id: "empty-org" },
			{ beginDeletion, listOwnedAgentUserIds, deleteAgent, markDeletionReady, markDeletionFailed },
		);

		expect(deleteAgent).not.toHaveBeenCalled();
		expect(markDeletionReady).toHaveBeenCalled();
	});

	test("records a resumable deletion intent when a later agent cleanup fails", async () => {
		const owner = { type: "organization" as const, id: "org-1" };
		const failure = new Error("second agent failed");
		const beginDeletion = vi.fn<OwnedAgentDeletionDependencies["beginDeletion"]>(async () => {});
		const listOwnedAgentUserIds = vi.fn<OwnedAgentDeletionDependencies["listOwnedAgentUserIds"]>(async () => [
			"agent-a",
			"agent-b",
		]);
		const deleteAgent = vi
			.fn<OwnedAgentDeletionDependencies["deleteAgent"]>()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(failure);
		const markDeletionReady = vi.fn<OwnedAgentDeletionDependencies["markDeletionReady"]>(async () => {});
		const markDeletionFailed = vi.fn<OwnedAgentDeletionDependencies["markDeletionFailed"]>(async () => {});

		await expect(
			deleteOwnedAgentsAfterRelationshipMutations(owner, {
				beginDeletion,
				listOwnedAgentUserIds,
				deleteAgent,
				markDeletionReady,
				markDeletionFailed,
			}),
		).rejects.toBe(failure);
		expect(markDeletionFailed).toHaveBeenCalledWith(owner, failure);
		expect(markDeletionReady).not.toHaveBeenCalled();
	});
});
