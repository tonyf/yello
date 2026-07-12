import { beforeEach, describe, expect, test, vi } from "vitest";

let selectResult: unknown[] = [];
const mockRemoveSearchDocument = vi.hoisted(() => vi.fn());
const mockSyncSearchDocument = vi.hoisted(() => vi.fn());
const mockTrackAgentDelta = vi.hoisted(() => vi.fn());

const selectChain = {
	from: vi.fn(() => selectChain),
	where: vi.fn(async () => selectResult),
};
const mockDb = {
	select: vi.fn(() => selectChain),
};

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/db/schema", () => ({
	agentOwnership: { agentUserId: {}, ownerType: {}, ownerUserId: {}, ownerOrgId: {} },
}));
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => ({ args }),
	eq: (...args: unknown[]) => ({ args }),
}));
vi.mock("@/lib/billing", () => ({ trackAgentDelta: mockTrackAgentDelta }));
vi.mock("@/lib/search", () => ({
	assertAgentSearchMutationSucceeded: (result: { ok: boolean; reason?: string }) => {
		if (!result.ok) throw new Error(result.reason ?? "search failed");
	},
	removePublicAgentSearchDocument: mockRemoveSearchDocument,
	syncPublicAgentSearchDocumentByUserId: mockSyncSearchDocument,
}));

const { finalizeOwnedAgentDeletion, prepareOwnedAgentDeletion, syncOwnedAgentSearchDocuments } = await import(
	"@/lib/agent-lifecycle"
);

describe("prepareOwnedAgentDeletion", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		selectResult = [{ agentUserId: "agent-1" }, { agentUserId: "agent-2" }];
		mockRemoveSearchDocument.mockResolvedValue({ ok: true, action: "delete" });
		mockSyncSearchDocument.mockResolvedValue({ ok: true, action: "upsert" });
		mockTrackAgentDelta.mockResolvedValue(undefined);
	});

	test("reindexes every agent after its owner profile changes", async () => {
		await syncOwnedAgentSearchDocuments({ type: "organization", organizationId: "org-1" });
		expect(mockSyncSearchDocument).toHaveBeenCalledTimes(2);
		expect(mockSyncSearchDocument).toHaveBeenNthCalledWith(1, "agent-1");
		expect(mockSyncSearchDocument).toHaveBeenNthCalledWith(2, "agent-2");
	});

	test("prepares search cleanup without committing database or billing mutations", async () => {
		await expect(prepareOwnedAgentDeletion({ type: "organization", organizationId: "org-1" })).resolves.toBe(2);
		expect(mockRemoveSearchDocument).toHaveBeenCalledTimes(2);
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();

		await finalizeOwnedAgentDeletion({ type: "organization", organizationId: "org-1" }, 2);
		expect(mockTrackAgentDelta).toHaveBeenCalledWith("org-1", -2);
	});

	test("aborts owner deletion preparation when search cleanup fails", async () => {
		mockRemoveSearchDocument.mockResolvedValueOnce({ ok: false, reason: "index unavailable" });
		await expect(prepareOwnedAgentDeletion({ type: "user", userId: "owner-1" })).rejects.toThrow("index unavailable");
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});
});
