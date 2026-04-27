import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function resetDbResults() {
	dbResults = [];
	dbResultIndex = 0;
}

function nextDbResult(): DbResult {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock(): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return new Proxy(() => {}, handler);
		},
		apply() {
			return new Proxy(() => {}, handler);
		},
	};

	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = {
	select: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).select(...args),
	insert: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).insert(...args),
	update: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).update(...args),
	delete: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).delete(...args),
};

const mockCreateEmbedding = vi.fn<(...args: unknown[]) => Promise<number[]>>().mockResolvedValue([0.12, 0.34]);
const mockGetMissingTurbopufferConfig = vi.fn<(...args: unknown[]) => string[]>(() => []);
const mockNamespace = {
	multiQuery: vi.fn<(...args: unknown[]) => Promise<{ results: { rows?: { id: string }[] }[] }>>(),
	write: vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>(),
};
const mockGetTurbopufferNamespace = vi.fn<(...args: unknown[]) => typeof mockNamespace | null>(() => mockNamespace);

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/lib/turbopuffer", () => ({
	createEmbedding: (...args: unknown[]) => mockCreateEmbedding(...args),
	getMissingTurbopufferConfig: (...args: unknown[]) => mockGetMissingTurbopufferConfig(...args),
	getTurbopufferNamespace: (...args: unknown[]) => mockGetTurbopufferNamespace(...args),
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};

	return {
		user: makeTable("user", [
			"id",
			"name",
			"email",
			"agentAuthId",
			"agentDescription",
			"username",
			"isPublic",
			"image",
			"role",
		]),
		member: makeTable("member", ["id", "organizationId", "userId", "role", "createdAt"]),
		organization: makeTable("organization", ["id", "name", "slug"]),
		team: makeTable("team", ["id", "name", "organizationId", "createdAt", "updatedAt"]),
		teamMember: makeTable("teamMember", ["id", "teamId", "userId", "createdAt"]),
		agentContact: makeTable("agentContact", ["id", "agentUserId", "contactUserId", "organizationId", "createdAt"]),
		agent: makeTable("agent", ["id", "userId", "status", "mode", "lastUsedAt", "hostId", "publicKey"]),
		agentCapabilityGrant: makeTable("agentCapabilityGrant", [
			"id",
			"agentId",
			"capability",
			"status",
			"grantedBy",
			"expiresAt",
		]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	ilike: (...args: unknown[]) => ({ _op: "ilike", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	count: () => ({ _op: "count" }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	aliasedTable: (table: unknown, alias: string) => {
		const base = table && typeof table === "object" ? { ...table } : {};
		return { ...base, _alias: alias };
	},
}));

const {
	removePublicAgentSearchDocument,
	removePublicAgentSearchDocumentsByOrganizationId,
	removePublicAgentSearchDocumentsByUserId,
	searchPublicAgents,
	syncPublicAgentSearchDocumentByUserId,
	syncPublicAgentSearchDocumentsByOrganizationId,
	syncPublicAgentSearchDocumentsByUserId,
} = await import("@/lib/agent-search");

beforeEach(() => {
	vi.clearAllMocks();
	resetDbResults();
	delete process.env.TURBOPUFFER_API_KEY;
	delete process.env.TURBOPUFFER_REGION;
	delete process.env.TURBOPUFFER_NAMESPACE;
	delete process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE;
	delete process.env.OPENAI_API_KEY;
	mockCreateEmbedding.mockResolvedValue([0.12, 0.34]);
	mockGetMissingTurbopufferConfig.mockReturnValue([]);
	mockGetTurbopufferNamespace.mockReturnValue(mockNamespace);
	mockNamespace.multiQuery.mockReset();
	mockNamespace.write.mockReset();
	mockNamespace.write.mockResolvedValue({});
});

describe("searchPublicAgents", () => {
	test("uses the database path when no query is provided", async () => {
		pushDbResult([{ count: 2 }]);
		pushDbResult([
			{
				memberId: "mem-2",
				userId: "user-2",
				organizationId: "org-2",
				organizationName: "Second Org",
				name: "Second Bot",
				username: "second-bot",
				description: "The second public agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-02T00:00:00.000Z"),
			},
			{
				memberId: "mem-1",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "First Org",
				name: "First Bot",
				username: "first-bot",
				description: "The first public agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
			},
		]);

		const result = await searchPublicAgents({ page: 1, pageSize: 20 });

		expect(result.pagination).toEqual({
			page: 1,
			pageSize: 20,
			total: 2,
			totalPages: 1,
		});
		expect(result.data.map((row) => row.memberId)).toEqual(["mem-2", "mem-1"]);
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
	});

	test("uses hybrid Turbopuffer retrieval and preserves fused order when hydrating rows", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		mockNamespace.multiQuery.mockResolvedValue({
			results: [{ rows: [{ id: "mem-2" }, { id: "mem-1" }] }, { rows: [{ id: "mem-1" }, { id: "mem-3" }] }],
		});

		pushDbResult([
			{
				memberId: "mem-3",
				userId: "user-3",
				organizationId: "org-3",
				organizationName: "Third Org",
				name: "Third Bot",
				username: "third-bot",
				description: "Third result",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-03T00:00:00.000Z"),
			},
			{
				memberId: "mem-1",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "First Org",
				name: "First Bot",
				username: "first-bot",
				description: "First result",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
			},
			{
				memberId: "mem-2",
				userId: "user-2",
				organizationId: "org-2",
				organizationName: "Second Org",
				name: "Second Bot",
				username: "second-bot",
				description: "Second result",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-02T00:00:00.000Z"),
			},
		]);

		const result = await searchPublicAgents({ q: "research", page: 1, pageSize: 2 });

		expect(mockCreateEmbedding).toHaveBeenCalledWith("research");
		expect(mockNamespace.multiQuery).toHaveBeenCalledWith(
			expect.objectContaining({
				queries: [
					expect.objectContaining({
						rank_by: ["vector", "ANN", [0.12, 0.34]],
					}),
					expect.objectContaining({
						rank_by: ["searchText", "BM25", "research", { last_as_prefix: true }],
					}),
				],
			}),
		);
		expect(result.pagination).toEqual({
			page: 1,
			pageSize: 2,
			total: 3,
			totalPages: 2,
		});
		expect(result.data.map((row) => row.memberId)).toEqual(["mem-1", "mem-2"]);
	});

	test("falls back to the database path when Turbopuffer config is unavailable", async () => {
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		pushDbResult([{ count: 1 }]);
		pushDbResult([
			{
				memberId: "mem-db-1",
				userId: "user-db-1",
				organizationId: "org-db-1",
				organizationName: "Fallback Org",
				name: "Fallback Bot",
				username: "fallback-bot",
				description: "DB fallback result",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
			},
		]);

		const result = await searchPublicAgents({ q: "fallback", page: 1, pageSize: 20 });

		expect(result.pagination.total).toBe(1);
		expect(result.data[0]?.memberId).toBe("mem-db-1");
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
	});

	test("falls back to the database path when hybrid search throws", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockRejectedValueOnce(new Error("tpuf unavailable"));

		pushDbResult([{ count: 1 }]);
		pushDbResult([
			{
				memberId: "mem-db-2",
				userId: "user-db-2",
				organizationId: "org-db-2",
				organizationName: "Fallback Org",
				name: "Recovered Bot",
				username: "recovered-bot",
				description: "Recovered from DB",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-02T00:00:00.000Z"),
			},
		]);

		const result = await searchPublicAgents({ q: "recover", page: 1, pageSize: 20 });

		expect(result.pagination.total).toBe(1);
		expect(result.data[0]?.memberId).toBe("mem-db-2");
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
	});
});

describe("syncPublicAgentSearchDocumentByUserId", () => {
	test("upserts the public agent document into Turbopuffer", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			{
				memberId: "mem-1",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Agent One",
				username: "agent-one",
				description: "Helpful agent",
				image: "https://example.com/agent.png",
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
				role: "agent",
			},
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		expect(result).toEqual({ ok: true, action: "upsert", memberId: "mem-1" });
		expect(mockCreateEmbedding).toHaveBeenCalledWith("Agent One\n@agent-one\nHelpful agent\nOrg One");
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				distance_metric: "cosine_distance",
				schema: expect.objectContaining({
					searchText: expect.objectContaining({ full_text_search: true, type: "string" }),
				}),
				upsert_rows: [
					expect.objectContaining({
						id: "mem-1",
						memberId: "mem-1",
						userId: "user-1",
						indexName: "public-agent",
						searchText: "Agent One\n@agent-one\nHelpful agent\nOrg One",
						vector: [0.12, 0.34],
					}),
				],
			}),
		);
	});

	test("deletes the Turbopuffer document when the agent is not public", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			{
				memberId: "mem-private",
				userId: "user-private",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Private Agent",
				username: "private-agent",
				description: "Private profile",
				image: null,
				isPublic: false,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
				role: "agent",
			},
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-private");

		expect(result).toEqual({ ok: true, action: "delete", memberId: "mem-private" });
		expect(mockCreateEmbedding).not.toHaveBeenCalled();
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["mem-private"] });
	});

	test("returns a skipped result when required config is missing", async () => {
		pushDbResult([
			{
				memberId: "mem-1",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Agent One",
				username: "agent-one",
				description: "Helpful agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
				role: "agent",
			},
		]);
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		expect(result).toEqual({
			ok: false,
			reason: "Missing required search index config: TURBOPUFFER_API_KEY, OPENAI_API_KEY",
			memberId: "mem-1",
		});
		expect(mockNamespace.write).not.toHaveBeenCalled();
	});
});

describe("syncPublicAgentSearchDocumentsByUserId", () => {
	test("upserts public memberships and deletes non-public memberships for the user", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 1 }).mockResolvedValueOnce({ rows_deleted: 1 });

		pushDbResult([
			{
				memberId: "mem-public",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Agent One",
				username: "agent-one",
				description: "Helpful agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
				role: "agent",
			},
			{
				memberId: "mem-private",
				userId: "user-1",
				organizationId: "org-2",
				organizationName: "Org Two",
				name: "Agent One",
				username: "agent-one",
				description: "Private agent",
				image: null,
				isPublic: false,
				joinedAt: new Date("2025-01-02T00:00:00.000Z"),
				role: "agent",
			},
		]);

		const result = await syncPublicAgentSearchDocumentsByUserId("user-1");

		expect(result).toEqual({ ok: true, scanned: 2, upserted: 1, deleted: 1 });
		expect(mockCreateEmbedding).toHaveBeenCalledWith("Agent One\n@agent-one\nHelpful agent\nOrg One");
		expect(mockNamespace.write).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				upsert_rows: [expect.objectContaining({ id: "mem-public" })],
			}),
		);
		expect(mockNamespace.write).toHaveBeenNthCalledWith(2, { deletes: ["mem-private"] });
	});
});

describe("syncPublicAgentSearchDocumentsByOrganizationId", () => {
	test("reindexes every public agent in the organization", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 2 });

		pushDbResult([
			{
				memberId: "mem-1",
				userId: "user-1",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Agent One",
				username: "agent-one",
				description: "Helpful agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-01T00:00:00.000Z"),
			},
			{
				memberId: "mem-2",
				userId: "user-2",
				organizationId: "org-1",
				organizationName: "Org One",
				name: "Agent Two",
				username: "agent-two",
				description: "Second agent",
				image: null,
				isPublic: true,
				joinedAt: new Date("2025-01-02T00:00:00.000Z"),
			},
		]);

		const result = await syncPublicAgentSearchDocumentsByOrganizationId("org-1");

		expect(result).toEqual({ ok: true, scanned: 2, upserted: 2, deleted: 0 });
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				upsert_rows: [expect.objectContaining({ id: "mem-1" }), expect.objectContaining({ id: "mem-2" })],
			}),
		);
	});
});

describe("removePublicAgentSearchDocument", () => {
	test("deletes the Turbopuffer document by member id", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		const result = await removePublicAgentSearchDocument("mem-9");

		expect(result).toEqual({ ok: true, action: "delete", memberId: "mem-9" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["mem-9"] });
	});
});

describe("bulk public-agent removals", () => {
	test("deletes all indexed rows for a user", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_deleted: 2, rows_remaining: 0 });

		const result = await removePublicAgentSearchDocumentsByUserId("user-9");

		expect(result).toEqual({ ok: true, scanned: 0, upserted: 0, deleted: 2 });
		expect(mockNamespace.write).toHaveBeenCalledWith({
			delete_by_filter: [
				"And",
				[
					["indexName", "Eq", "public-agent"],
					["userId", "Eq", "user-9"],
				],
			],
			delete_by_filter_allow_partial: true,
		});
	});

	test("deletes all indexed rows for an organization", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_deleted: 3, rows_remaining: 0 });

		const result = await removePublicAgentSearchDocumentsByOrganizationId("org-9");

		expect(result).toEqual({ ok: true, scanned: 0, upserted: 0, deleted: 3 });
		expect(mockNamespace.write).toHaveBeenCalledWith({
			delete_by_filter: [
				"And",
				[
					["indexName", "Eq", "public-agent"],
					["organizationId", "Eq", "org-9"],
				],
			],
			delete_by_filter_allow_partial: true,
		});
	});
});
