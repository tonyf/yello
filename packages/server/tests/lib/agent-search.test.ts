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
		agentOwnership: makeTable("agentOwnership", [
			"id",
			"agentUserId",
			"ownerType",
			"ownerUserId",
			"ownerOrgId",
			"teamId",
			"createdByUserId",
			"createdAt",
			"updatedAt",
		]),
		agentVisibilityGrant: makeTable("agentVisibilityGrant", [
			"id",
			"agentUserId",
			"audienceOrgId",
			"grantedByUserId",
			"createdAt",
		]),
		team: makeTable("team", ["id", "name", "organizationId", "createdAt", "updatedAt"]),
		teamMember: makeTable("teamMember", ["id", "teamId", "userId", "createdAt"]),
		agentContact: makeTable("agentContact", [
			"id",
			"agentUserId",
			"contactUserId",
			"organizationId",
			"policy",
			"createdAt",
		]),
		agent: makeTable("agent", ["id", "userId", "status", "mode", "lastUsedAt", "hostId", "publicKey"]),
		agentCapabilityGrant: makeTable("agentCapabilityGrant", [
			"id",
			"agentId",
			"capability",
			"status",
			"grantedBy",
			"expiresAt",
		]),
		friendRequest: makeTable("friendRequest", [
			"id",
			"organizationId",
			"fromAgentUserId",
			"toAgentUserId",
			"reason",
			"permissions",
			"status",
			"createdByUserId",
			"sendApprovedByUserId",
			"createdAt",
			"sendApprovedAt",
			"deniedAt",
			"respondedAt",
		]),
		chat: makeTable("chat", ["id", "organizationId", "userAId", "userBId", "createdAt"]),
		chatReadCursor: makeTable("chatReadCursor", ["id", "chatId", "userId", "lastReadSeqNum", "updatedAt"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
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

const { removePublicAgentSearchDocument, searchPublicAgents, syncPublicAgentSearchDocumentByUserId } = await import(
	"@/lib/search"
);

function publicAgent(overrides: Record<string, unknown> = {}) {
	return {
		userId: "user-1",
		name: "Agent One",
		username: "agent-one",
		ownerHandle: "acme",
		description: "Helpful agent",
		image: null,
		isPublic: true,
		...overrides,
	};
}

function publicAgentSource(overrides: Record<string, unknown> = {}) {
	return {
		...publicAgent(),
		hasOwnership: true,
		role: "agent",
		audienceOrgIds: [],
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
			results: [{ rows: [{ id: "user-2" }, { id: "user-1" }] }, { rows: [{ id: "user-1" }, { id: "user-3" }] }],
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

	test("uses database search for granted private agents when search config is unavailable", async () => {
		pushDbResult([publicAgent({ userId: "private-contact-1", name: "Private Research Bot", isPublic: false })]);

		const result = await searchPublicAgents({
			audienceOrgIds: ["org-1"],
			q: "research",
			page: 1,
			pageSize: 20,
		});

		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
		expect(result.data.map((row) => row.userId)).toEqual(["private-contact-1"]);
		expect(result.pagination).toEqual({
			mode: "infinite",
			pageSize: 20,
			hasMore: false,
			nextExcludeUserIds: ["private-contact-1"],
		});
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
								["Or", [["isPublic", "Eq", true]]],
								["id", "NotIn", ["user-rendered", "user-old"]],
							],
						],
					}),
					expect.objectContaining({
						filters: [
							"And",
							[
								["indexName", "Eq", "public-agent"],
								["Or", [["isPublic", "Eq", true]]],
								["id", "NotIn", ["user-rendered", "user-old"]],
							],
						],
					}),
				],
			}),
		);
	});

	test("filters hybrid retrieval to public agents or grants for viewer orgs", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		mockNamespace.multiQuery.mockResolvedValue({
			results: [{ rows: [] }, { rows: [] }],
		});

		await searchPublicAgents({
			audienceOrgIds: ["org-1", "org-2"],
			q: "research",
			page: 1,
			pageSize: 20,
		});

		expect(mockNamespace.multiQuery).toHaveBeenCalledWith(
			expect.objectContaining({
				queries: expect.arrayContaining([
					expect.objectContaining({
						filters: [
							"And",
							[
								["indexName", "Eq", "public-agent"],
								[
									"Or",
									[
										["isPublic", "Eq", true],
										["audienceOrgIds", "ContainsAny", ["org-1", "org-2"]],
									],
								],
							],
						],
					}),
				]),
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
		pushDbResult([]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		expect(result).toEqual({ ok: true, action: "upsert", userId: "user-1" });
		expect(mockCreateEmbedding).toHaveBeenCalledWith("Agent One\nacme/agent-one\n@agent-one\nHelpful agent");
		expect(mockNamespace.write).toHaveBeenCalledWith(
			expect.objectContaining({
				distance_metric: "cosine_distance",
			}),
		);
		const write = mockNamespace.write.mock.calls[0]?.[0] as {
			schema: Record<string, unknown>;
			upsert_rows: Record<string, unknown>[];
		};
		expect(write.schema).toEqual({
			audienceOrgIds: { type: "[]string", filterable: true },
			isPublic: { type: "bool", filterable: true },
			indexName: { type: "string", filterable: true },
			searchText: { type: "string", full_text_search: true, filterable: false },
			vector: { type: "[1536]f16", ann: true },
		});
		expect(write.upsert_rows[0]).toEqual({
			id: "user-1",
			audienceOrgIds: [],
			indexName: "public-agent",
			isPublic: true,
			searchText: "Agent One\nacme/agent-one\n@agent-one\nHelpful agent",
			vector: [0.12, 0.34],
		});
	});

	test("upserts a granted private agent user document into Turbopuffer", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				userId: "user-private",
				isPublic: false,
			}),
		]);
		pushDbResult([{ audienceOrgId: "org-1" }]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-private");

		expect(result).toEqual({ ok: true, action: "upsert", userId: "user-private" });
		const write = mockNamespace.write.mock.calls[0]?.[0] as {
			upsert_rows: Record<string, unknown>[];
		};
		expect(write.upsert_rows[0]).toMatchObject({
			id: "user-private",
			isPublic: false,
			audienceOrgIds: ["org-1"],
		});
	});

	test("deletes the user document when the private agent has no visibility grants", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			publicAgentSource({
				userId: "user-no-member",
				isPublic: false,
			}),
		]);
		pushDbResult([]);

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
		pushDbResult([]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-human");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-human" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-human"] });
	});

	test("returns a skipped result when required config is missing", async () => {
		pushDbResult([publicAgentSource()]);
		pushDbResult([]);
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		const result = await syncPublicAgentSearchDocumentByUserId("user-1");

		// Skipped, not failed: agent CRUD must work without optional search infrastructure.
		expect(result).toEqual({
			ok: true,
			action: "skipped",
			reason: "Missing search index config: TURBOPUFFER_API_KEY, OPENAI_API_KEY",
			userId: "user-1",
		});
		expect(mockNamespace.write).not.toHaveBeenCalled();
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
