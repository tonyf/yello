import { beforeEach, describe, expect, test, vi } from "vitest";

let selectResult: unknown[] = [];
const mockDeleteWhere = vi.hoisted(() => vi.fn(async () => []));
const mockRemoveSearchDocument = vi.hoisted(() => vi.fn());
const mockTrackAgentDelta = vi.hoisted(() => vi.fn());

const selectChain = {
	from: vi.fn(() => selectChain),
	where: vi.fn(async () => selectResult),
};
const deleteChain = { where: mockDeleteWhere };
const mockDb = {
	select: vi.fn(() => selectChain),
	delete: vi.fn(() => deleteChain),
	transaction: vi.fn(async (callback: (tx: typeof mockDb) => unknown) => callback(mockDb)),
};

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/db/schema", () => ({
	agentOwnership: { agentUserId: {}, ownerType: {}, ownerUserId: {}, ownerOrgId: {} },
	user: { id: {} },
}));
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => ({ args }),
	eq: (...args: unknown[]) => ({ args }),
	inArray: (...args: unknown[]) => ({ args }),
}));
vi.mock("@/lib/billing", () => ({ trackAgentDelta: mockTrackAgentDelta }));
vi.mock("@/lib/search", () => ({
	assertAgentSearchMutationSucceeded: (result: { ok: boolean; reason?: string }) => {
		if (!result.ok) throw new Error(result.reason ?? "search failed");
	},
	removePublicAgentSearchDocument: mockRemoveSearchDocument,
	syncPublicAgentSearchDocumentByUserId: vi.fn(),
}));

const { deleteOwnedAgents } = await import("@/lib/agent-lifecycle");

describe("deleteOwnedAgents", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		selectResult = [{ agentUserId: "agent-1" }, { agentUserId: "agent-2" }];
		mockRemoveSearchDocument.mockResolvedValue({ ok: true, action: "delete" });
		mockTrackAgentDelta.mockResolvedValue(undefined);
	});

	test("removes search documents, users, and billing usage before owner deletion", async () => {
		await expect(deleteOwnedAgents({ type: "organization", organizationId: "org-1" })).resolves.toBe(2);
		expect(mockRemoveSearchDocument).toHaveBeenCalledTimes(2);
		expect(mockDb.delete).toHaveBeenCalled();
		expect(mockTrackAgentDelta).toHaveBeenCalledWith("org-1", -2);
	});

	test("aborts database deletion when search cleanup fails", async () => {
		mockRemoveSearchDocument.mockResolvedValueOnce({ ok: false, reason: "index unavailable" });
		await expect(deleteOwnedAgents({ type: "user", userId: "owner-1" })).rejects.toThrow("index unavailable");
		expect(mockDb.delete).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});
});
