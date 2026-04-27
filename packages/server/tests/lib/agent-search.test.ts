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
	exists: vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true),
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
			"createdAt",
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
	notInArray: (...args: unknown[]) => ({ _op: "notInArray", args }),
	count: () => ({ _op: "count" }),
	countDistinct: (...args: unknown[]) => ({ _op: "countDistinct", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	aliasedTable: (table: unknown, alias: string) => {
		const base = table && typeof table === "object" ? { ...table } : {};
		return { ...base, _alias: alias };
	},
}));

const {
	backfillPublicAgentsToTurbopuffer,
	removePublicAgentSearchDocument,
	removePublicAgentSearchDocumentsByOrganizationId,
	removePublicAgentSearchDocumentsByUserId,
	searchPublicAgents,
	syncPublicAgentSearchDocumentByUserId,
	syncPublicAgentSearchDocumentsByOrganizationId,
	syncPublicAgentSearchDocumentsByUserId,
} = await import("@/lib/agent-search");

function publicAgent(overrides: Record<string, unknown> = {}) {
	return {
		userId: "user-1",
		name: "Agent One",
		username: "agent-one",
		description: "Helpful agent",
		image: null,
		isPublic: true,
		...overrides,
	};
}

function publicAgentSource(overrides: Record<string, unknown> = {}) {
	return {
		...publicAgent(),
		agentMemberId: "mem-1",
		role: "agent",
		...overrides,
	};
}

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
	mockNamespace.exists.mockReset();
	mockNamespace.exists.mockResolvedValue(true);
	mockNamespace.multiQuery.mockReset();
	mockNamespace.write.mockReset();
	mockNamespace.write.mockResolvedValue({});
});

describe("searchPublicAgents", () => {
	test("uses the database path when no query is provided", async () => {
		pushDbResult([{ count: 2 }]);
		pushDbResult([
			publicAgent({ userId: "user-2", name: "Second Bot", username: "second-bot" }),
			publicAgent({ userId: "user-1", name: "First Bot", username: "first-bot" }),
		]);

		const result = await searchPublicAgents({ page: 1, pageSize: 20 });

		expect(result.pagination).toEqual({
			page: 1,
			pageSize: 20,
			total: 2,
			totalPages: 1,
		});
		expect(result.data.map((row) => row.userId)).toEqual(["user-2", "user-1"]);
		expect(result.data[0]).not.toHaveProperty("memberId");
		expect(result.data[0]).not.toHaveProperty("organizationName");
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
	});

	test("uses hybrid Turbopuffer retrieval and preserves fused order when hydrating rows", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		mockNamespace.multiQuery.mockResolvedValue({
			results: [
				{ rows: [{ id: "user-2" }, { id: "user-1" }] },
				{ rows: [{ id: "user-1" }, { id: "user-3" }] },
			],
		});

		pushDbResult([
			publicAgent({ userId: "user-3", name: "Third Bot" }),
			publicAgent({ userId: "user-1", name: "First Bot" }),
			publicAgent({ userId: "user-2", name: "Second Bot" }),
		]);

		const result = await searchPublicAgents({ q: "research", page: 1, pageSize: 2 });

		expect(mockCreateEmbedding).toHaveBeenCalledWith("research");
		expect(mockNamespace.multiQuery).toHaveBeenCalledWith(
			expect.objectContaining({
				queries: [
					expect.objectContaining({
						rank_by: ["vector", "ANN", [0.12, 0.34]],
						limit: 40,
					}),
					expect.objectContaining({
						rank_by: ["searchText", "BM25", "research", { last_as_prefix: true }],
						limit: 40,
					}),
				],
			}),
		);
		expect(result.pagination).toEqual({
			mode: "infinite",
			pageSize: 2,
			hasMore: true,
			nextExcludeUserIds: ["user-1", "user-2"],
		});
		expect(result.data.map((row) => row.userId)).toEqual(["user-1", "user-2"]);
	});

	test("excludes already rendered user ids from both hybrid retrieval queries", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		mockNamespace.multiQuery.mockResolvedValue({
			results: [{ rows: [] }, { rows: [] }],
		});

		const result = await searchPublicAgents({
			excludeUserIds: ["user-rendered", "user-old"],
			q: "research",
			page: 1,
			pageSize: 20,
		});

		expect(result.pagination).toEqual({
			mode: "infinite",
			pageSize: 20,
			hasMore: false,
			nextExcludeUserIds: ["user-rendered", "user-old"],
		});
		expect(mockNamespace.multiQuery).toHaveBeenCalledWith(
			expect.objectContaining({
				queries: [
					expect.objectContaining({
						filters: [
							"And",
							[
								["indexName", "Eq", "public-agent"],
								["isPublic", "Eq", true],
								["userId", "NotIn", ["user-rendered", "user-old"]],
							],
						],
					}),
					expect.objectContaining({
						filters: [
							"And",
							[
								["indexName", "Eq", "public-agent"],
								["isPublic", "Eq", true],
								["userId", "NotIn", ["user-rendered", "user-old"]],
							],
						],
					}),
				],
			}),
		);
	});

	test("falls back to infinite database search when Turbopuffer config is unavailable", async () => {
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		pushDbResult([publicAgent({ userId: "user-db-1", name: "Fallback Bot" })]);

		const result = await searchPublicAgents({
			excludeUserIds: ["user-rendered"],
			q: "fallback",
			page: 1,
			pageSize: 20,
		});

		expect(result.pagination).toEqual({
			mode: "infinite",
			pageSize: 20,
			hasMore: false,
			nextExcludeUserIds: ["user-rendered", "user-db-1"],
		});
		expect(result.data[0]?.userId).toBe("user-db-1");
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
	});

	test("falls back to infinite database search when hybrid search throws", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockRejectedValueOnce(new Error("tpuf unavailable"));

		pushDbResult([publicAgent({ userId: "user-db-2", name: "Recovered Bot" })]);

		const result = await searchPublicAgents({ q: "recover", page: 1, pageSize: 20 });

		expect(result.pagination).toEqual({
			mode: "infinite",
			pageSize: 20,
			hasMore: false,
			nextExcludeUserIds: ["user-db-2"],
		});
		expect(result.data[0]?.userId).toBe("user-db-2");
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
	});
});

describe("syncPublicAgentSearchDocumentByUserId", () => {
	test("upserts the public agent user document into Turbopuffer", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				image: "https://example.com/agent.png",
			}),
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		expect(result).toEqual({ ok: true, action: "upsert", userId: "user-1" });
		expect(mockCreateEmbedding).toHaveBeenCalledWith("Agent One\n@agent-one\nHelpful agent");
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				distance_metric: "cosine_distance",
				schema: expect.not.objectContaining({
					memberId: expect.anything(),
					organizationId: expect.anything(),
					organizationName: expect.anything(),
					joinedAt: expect.anything(),
				}),
				upsert_rows: [
					expect.objectContaining({
						id: "user-1",
						userId: "user-1",
						indexName: "public-agent",
						searchText: "Agent One\n@agent-one\nHelpful agent",
						vector: [0.12, 0.34],
					}),
				],
			}),
		);
		const row = (mockNamespace.write.mock.calls[0]?.[0] as { upsert_rows: Record<string, unknown>[] }).upsert_rows[0];
		expect(row).not.toHaveProperty("backfillRunId");
		expect(row).not.toHaveProperty("memberId");
		expect(row).not.toHaveProperty("organizationId");
		expect(row).not.toHaveProperty("organizationName");
		expect(row).not.toHaveProperty("joinedAt");
	});

	test("deletes the user document when the agent is not public", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				userId: "user-private",
				isPublic: false,
			}),
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-private");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-private" });
		expect(mockCreateEmbedding).not.toHaveBeenCalled();
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-private"] });
	});

	test("deletes the user document when the agent has no agent memberships", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				userId: "user-no-member",
				agentMemberId: null,
			}),
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-no-member");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-no-member" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-no-member"] });
	});

	test("deletes the user document when the user is not an agent", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				userId: "user-human",
				role: "user",
			}),
		]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-human");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-human" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-human"] });
	});

	test("returns a skipped result when required config is missing", async () => {
		pushDbResult([publicAgentSource()]);
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		expect(result).toEqual({
			ok: false,
			reason: "Missing required search index config: TURBOPUFFER_API_KEY, OPENAI_API_KEY",
			userId: "user-1",
		});
		expect(mockNamespace.write).not.toHaveBeenCalled();
	});
});

describe("syncPublicAgentSearchDocumentsByUserId", () => {
	test("keeps the legacy bulk helper as a user-scoped sync wrapper", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 1 });

		pushDbResult([publicAgentSource()]);

		const result = await syncPublicAgentSearchDocumentsByUserId("user-1");

		expect(result).toEqual({ ok: true, scanned: 1, upserted: 1, deleted: 0 });
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				upsert_rows: [expect.objectContaining({ id: "user-1" })],
			}),
		);
		const row = (mockNamespace.write.mock.calls[0]?.[0] as { upsert_rows: Record<string, unknown>[] }).upsert_rows[0];
		expect(row).not.toHaveProperty("backfillRunId");
	});
});

describe("syncPublicAgentSearchDocumentsByOrganizationId", () => {
	test("reindexes each unique public agent user in the organization", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 2 });

		pushDbResult([
			publicAgent({ userId: "user-1", name: "Agent One" }),
			publicAgent({ userId: "user-2", name: "Agent Two", username: "agent-two" }),
		]);

		const result = await syncPublicAgentSearchDocumentsByOrganizationId("org-1");

		expect(result).toEqual({ ok: true, scanned: 2, upserted: 2, deleted: 0 });
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				upsert_rows: [expect.objectContaining({ id: "user-1" }), expect.objectContaining({ id: "user-2" })],
			}),
		);
		const rows = (mockNamespace.write.mock.calls[0]?.[0] as { upsert_rows: Record<string, unknown>[] }).upsert_rows;
		expect(rows[0]).not.toHaveProperty("backfillRunId");
		expect(rows[1]).not.toHaveProperty("backfillRunId");
	});
});

describe("backfillPublicAgentsToTurbopuffer", () => {
	test("marks backfill rows and limits stale cleanup to rows older than the run", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 1 }).mockResolvedValueOnce({
			rows_deleted: 2,
			rows_remaining: false,
		});

		pushDbResult([publicAgent({ userId: "user-1" })]);

		const result = await backfillPublicAgentsToTurbopuffer({ runId: "backfill-run-1" });

		expect(result).toEqual({
			skipped: false,
			namespace: "agents-test",
			runId: "backfill-run-1",
			scanned: 1,
			indexed: 1,
			staleDeleted: 2,
		});
		expect(mockNamespace.write).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				upsert_rows: [
					expect.objectContaining({
						id: "user-1",
						backfillRunId: "backfill-run-1",
					}),
				],
			}),
		);
		expect(mockNamespace.write).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				delete_by_filter: [
					"And",
					[
						["indexName", "Eq", "public-agent"],
						["backfillRunId", "NotEq", "backfill-run-1"],
						["indexedAt", "Lt", expect.any(String)],
					],
				],
			}),
		);
	});
});

describe("removePublicAgentSearchDocument", () => {
	test("deletes the Turbopuffer document by user id", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		const result = await removePublicAgentSearchDocument("user-9");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-9" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-9"] });
	});
});

describe("bulk public-agent removals", () => {
	test("deletes the single indexed row for a user", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_deleted: 1 });

		const result = await removePublicAgentSearchDocumentsByUserId("user-9");

		expect(result).toEqual({ ok: true, scanned: 0, upserted: 0, deleted: 1 });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-9"] });
	});

	test("reconciles the full namespace after an organization deletion", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.write.mockResolvedValueOnce({ rows_upserted: 1 }).mockResolvedValueOnce({
			rows_deleted: 2,
			rows_remaining: false,
		});

		pushDbResult([publicAgent({ userId: "user-1" })]);

		const result = await removePublicAgentSearchDocumentsByOrganizationId("org-9");

		expect(result).toEqual({ ok: true, scanned: 1, upserted: 1, deleted: 2 });
		expect(mockNamespace.write).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				delete_by_filter: [
					"And",
					[
						["indexName", "Eq", "public-agent"],
						["backfillRunId", "NotEq", expect.any(String)],
						["indexedAt", "Lt", expect.any(String)],
					],
				],
			}),
		);
	});
});
