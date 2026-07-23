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

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("@server/infra/turbopuffer", () => ({
	createEmbedding: (...args: unknown[]) => mockCreateEmbedding(...args),
	getMissingTurbopufferConfig: (...args: unknown[]) => mockGetMissingTurbopufferConfig(...args),
	getTurbopufferNamespace: (...args: unknown[]) => mockGetTurbopufferNamespace(...args),
}));

vi.mock("@server/db/schema", () => {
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
			"agentInternalDescription",
			"username",
			"isPublic",
			"image",
			"role",
			"banned",
			"createdAt",
		]),
		member: makeTable("member", ["id", "organizationId", "userId", "role", "createdAt"]),
		organization: makeTable("organization", ["id", "name", "slug", "logo"]),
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
		contactRelationship: makeTable("contactRelationship", ["id", "userAId", "userBId", "status"]),
		agent: makeTable("agent", ["id", "userId", "status", "mode", "lastUsedAt", "hostId", "publicKey"]),
		agentCapabilityGrant: makeTable("agentCapabilityGrant", [
			"id",
			"agentId",
			"capability",
			"status",
			"grantedBy",
			"expiresAt",
		]),
		contactRequest: makeTable("contactRequest", [
			"id",
			"organizationId",
			"sourceAgentUserId",
			"targetAgentUserId",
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
	exists: (...args: unknown[]) => ({ _op: "exists", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
	ilike: (...args: unknown[]) => ({ _op: "ilike", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	notInArray: (...args: unknown[]) => ({ _op: "notInArray", args }),
	isNotNull: (...args: unknown[]) => ({ _op: "isNotNull", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	ne: (...args: unknown[]) => ({ _op: "ne", args }),
	gt: (...args: unknown[]) => ({ _op: "gt", args }),
	lt: (...args: unknown[]) => ({ _op: "lt", args }),
	count: () => ({ _op: "count" }),
	countDistinct: (...args: unknown[]) => ({ _op: "countDistinct", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	aliasedTable: (table: unknown, alias: string) => {
		const base = table && typeof table === "object" ? { ...table } : {};
		return { ...base, _alias: alias };
	},
}));

const { removeAgentDirectorySearchDocument, searchDirectoryAgents, syncAgentDirectorySearchDocumentByUserId } =
	await import("@server/infra/search");
const { decodeDirectoryCursor } = await import("@server/infra/search/cursor");

function directoryAgent(overrides: Record<string, unknown> = {}) {
	return {
		userId: "user-1",
		name: "Agent One",
		username: "agent-one",
		ownerHandle: "acme",
		description: "Helpful agent",
		image: null,
		isPublic: true,
		createdAtCursor: "2026-01-01T00:00:00.000000",
		ownerType: "organization",
		ownerUserId: null,
		ownerOrgId: "external-org",
		ownerName: "Acme",
		ownerImage: null,
		...overrides,
	};
}

function directoryAgentSource(overrides: Record<string, unknown> = {}) {
	return {
		...directoryAgent(),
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

const directorySource = {
	agentUserId: "source-1",
	ownerType: "organization" as const,
	ownerUserId: null,
	ownerOrgId: "org-1",
};

function searchOptions(overrides: Record<string, unknown> = {}) {
	return {
		cursor: null,
		limit: 20,
		q: null,
		source: directorySource,
		sourceAgentUserId: directorySource.agentUserId,
		viewer: "human:human-1",
		...overrides,
	};
}

describe("searchDirectoryAgents", () => {
	test("uses one cursor response shape for database browse", async () => {
		pushDbResult(
			[
				directoryAgent({ userId: "user-2", name: "Second Bot", username: "second-bot" }),
				directoryAgent({ userId: "user-1", name: "First Bot", username: "first-bot" }),
			],
			[],
			[],
		);

		const result = await searchDirectoryAgents(searchOptions());

		expect(result).toMatchObject({ hasMore: false, cursor: null });
		expect(result.data.map((row) => row.userId)).toEqual(["user-2", "user-1"]);
		expect(result.data[0]).toMatchObject({
			handle: "acme/second-bot",
			visibility: "public",
			relationshipState: "none",
			owner: { type: "organization", organizationId: "external-org", handle: "acme" },
		});
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();
	});

	test("uses bounded multi-query ANN plus BM25 and preserves fused order", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockResolvedValue({
			results: [{ rows: [{ id: "user-2" }, { id: "user-1" }] }, { rows: [{ id: "user-1" }, { id: "user-3" }] }],
		});
		pushDbResult(
			[
				directoryAgent({ userId: "user-3", name: "Third Bot" }),
				directoryAgent({ userId: "user-1", name: "First Bot" }),
				directoryAgent({ userId: "user-2", name: "Second Bot" }),
			],
			[],
			[],
		);

		const result = await searchDirectoryAgents(searchOptions({ q: "research", limit: 2 }));
		const expectedFilter = [
			"And",
			[
				["indexName", "In", ["agent-directory", "public-agent"]],
				[
					"Or",
					[
						["isPublic", "Eq", true],
						["audienceOrgIds", "ContainsAny", ["org-1"]],
					],
				],
				["id", "NotIn", ["source-1"]],
			],
		];

		expect(mockCreateEmbedding).toHaveBeenCalledWith("research");
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
		expect(mockNamespace.multiQuery).toHaveBeenCalledWith({
			queries: [
				expect.objectContaining({
					filters: expectedFilter,
					include_attributes: [],
					limit: 40,
					rank_by: ["vector", "ANN", [0.12, 0.34]],
				}),
				expect.objectContaining({
					filters: expectedFilter,
					include_attributes: [],
					limit: 40,
					rank_by: ["searchText", "BM25", "research", { last_as_prefix: true }],
				}),
			],
		});
		expect(result.data.map((row) => row.userId)).toEqual(["user-1", "user-2"]);
		expect(result.hasMore).toBe(true);
		expect(result.cursor).toMatch(/^v1\./);
	});

	test("backfills stale provider candidates from Postgres without unbounded provider calls", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockResolvedValue({
			results: [{ rows: [{ id: "stale" }, { id: "user-1" }] }, { rows: [{ id: "stale" }] }],
		});
		pushDbResult(
			[directoryAgent({ userId: "user-1", name: "Indexed Bot" })],
			[
				directoryAgent({ userId: "user-db-1", name: "Backfill Bot" }),
				directoryAgent({ userId: "user-db-2", name: "More Bot" }),
			],
			[],
			[],
		);

		const result = await searchDirectoryAgents(searchOptions({ q: "research", limit: 2 }));

		expect(result.data.map((row) => row.userId)).toEqual(["user-1", "user-db-1"]);
		expect(result.hasMore).toBe(true);
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
		expect(
			decodeDirectoryCursor(result.cursor, {
				q: "research",
				sourceAgentUserId: directorySource.agentUserId,
				viewer: "human:human-1",
			})?.providerIds,
		).toEqual(["user-1"]);
	});

	test("keeps authorized provider paging stable after removing stale ids from the cursor", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockResolvedValue({
			results: [
				{ rows: [{ id: "stale" }, { id: "user-1" }, { id: "user-2" }, { id: "user-3" }] },
				{ rows: [{ id: "stale" }] },
			],
		});
		const authorizedRows = [
			directoryAgent({ userId: "user-1", name: "First Bot" }),
			directoryAgent({ userId: "user-2", name: "Second Bot" }),
			directoryAgent({ userId: "user-3", name: "Third Bot" }),
		];
		pushDbResult(authorizedRows, [], []);

		const first = await searchDirectoryAgents(searchOptions({ q: "research", limit: 2 }));

		expect(first.data.map((row) => row.userId)).toEqual(["user-1", "user-2"]);
		expect(first.hasMore).toBe(true);
		expect(
			decodeDirectoryCursor(first.cursor, {
				q: "research",
				sourceAgentUserId: directorySource.agentUserId,
				viewer: "human:human-1",
			}),
		).toMatchObject({ providerIds: ["user-1", "user-2", "user-3"], providerOffset: 2 });

		pushDbResult(authorizedRows, [], [], []);
		const second = await searchDirectoryAgents(searchOptions({ cursor: first.cursor, q: "research", limit: 2 }));

		expect(second.data.map((row) => row.userId)).toEqual(["user-3"]);
		expect(second).toMatchObject({ cursor: null, hasMore: false });
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
	});

	test("removes unauthorized provider ids from cursors while preserving hybrid pagination", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockResolvedValue({
			results: [
				{
					rows: [{ id: "provider-1" }, { id: "stale" }, { id: "provider-2" }, { id: "provider-3" }],
				},
				{ rows: [{ id: "provider-1" }, { id: "stale" }, { id: "provider-2" }, { id: "provider-3" }] },
			],
		});
		pushDbResult(
			[
				directoryAgent({ userId: "provider-1" }),
				directoryAgent({ userId: "provider-2" }),
				directoryAgent({ userId: "provider-3" }),
			],
			[],
			[],
		);

		const context = {
			q: "research",
			sourceAgentUserId: directorySource.agentUserId,
			viewer: "human:human-1",
		};
		const first = await searchDirectoryAgents(searchOptions({ ...context, limit: 1 }));
		const firstCursor = decodeDirectoryCursor(first.cursor, context);

		expect(first.data.map((row) => row.userId)).toEqual(["provider-1"]);
		expect(firstCursor).toMatchObject({
			providerIds: ["provider-1", "provider-2", "provider-3"],
			providerOffset: 1,
		});

		// provider-2 becomes unauthorized between pages. The next cursor may retain
		// provider-1 because it was already disclosed, but must remove provider-2.
		pushDbResult(
			[directoryAgent({ userId: "provider-1" }), directoryAgent({ userId: "provider-3" })],
			[directoryAgent({ userId: "database-1" })],
			[],
			[],
		);
		const second = await searchDirectoryAgents(searchOptions({ ...context, cursor: first.cursor, limit: 1 }));
		const secondCursor = decodeDirectoryCursor(second.cursor, context);

		expect(second.data.map((row) => row.userId)).toEqual(["provider-3"]);
		expect(secondCursor).toMatchObject({
			providerIds: ["provider-1", "provider-3"],
			providerOffset: 2,
		});
		expect(secondCursor?.providerIds).not.toContain("stale");
		expect(secondCursor?.providerIds).not.toContain("provider-2");

		pushDbResult(
			[directoryAgent({ userId: "provider-1" }), directoryAgent({ userId: "provider-3" })],
			[directoryAgent({ userId: "database-1" })],
			[],
			[],
		);
		const third = await searchDirectoryAgents(searchOptions({ ...context, cursor: second.cursor, limit: 1 }));
		expect(third.data.map((row) => row.userId)).toEqual(["database-1"]);
		expect(third.hasMore).toBe(false);
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
	});

	test("falls back safely when provider config is absent or the provider fails", async () => {
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);
		pushDbResult([directoryAgent({ userId: "user-db-1", name: "Fallback Bot" })], [], []);
		const missingConfig = await searchDirectoryAgents(searchOptions({ q: "fallback" }));
		expect(missingConfig.data[0]?.userId).toBe("user-db-1");
		expect(mockNamespace.multiQuery).not.toHaveBeenCalled();

		resetDbResults();
		mockGetMissingTurbopufferConfig.mockReturnValue([]);
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";
		mockNamespace.multiQuery.mockRejectedValueOnce(new Error("tpuf unavailable"));
		pushDbResult([directoryAgent({ userId: "user-db-2", name: "Recovered Bot" })], [], []);
		const providerFailure = await searchDirectoryAgents(searchOptions({ q: "recover" }));
		expect(providerFailure.data[0]?.userId).toBe("user-db-2");
		expect(mockNamespace.multiQuery).toHaveBeenCalledTimes(1);
	});

	test("rejects malformed, oversized, tampered, or context-mismatched cursors before embedding", async () => {
		pushDbResult([directoryAgent(), directoryAgent({ userId: "user-2" })], [], []);
		const first = await searchDirectoryAgents(searchOptions({ limit: 1 }));
		expect(first.cursor).toBeTruthy();
		mockCreateEmbedding.mockClear();

		await expect(searchDirectoryAgents(searchOptions({ cursor: "malformed", limit: 1 }))).rejects.toThrow(
			"Invalid directory cursor",
		);
		await expect(searchDirectoryAgents(searchOptions({ cursor: "a".repeat(4097), limit: 1 }))).rejects.toThrow(
			"Invalid directory cursor",
		);
		await expect(searchDirectoryAgents(searchOptions({ cursor: `${first.cursor}x`, limit: 1 }))).rejects.toThrow(
			"Invalid directory cursor",
		);
		await expect(
			searchDirectoryAgents(searchOptions({ cursor: first.cursor, limit: 1, q: "different" })),
		).rejects.toThrow("Invalid directory cursor");
		expect(mockCreateEmbedding).not.toHaveBeenCalled();
	});
});

describe("syncAgentDirectorySearchDocumentByUserId", () => {
	test("upserts a public agent directory document into Turbopuffer", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			directoryAgentSource({
				agentInternalDescription: "Private manager context",
				image: "https://example.com/agent.png",
			}),
		]);
		pushDbResult([]);

		const result = await syncAgentDirectorySearchDocumentByUserId("user-1");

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
			indexName: "agent-directory",
			isPublic: true,
			searchText: "Agent One\nacme/agent-one\n@agent-one\nHelpful agent",
			vector: [0.12, 0.34],
		});
		expect(write.upsert_rows[0]).not.toHaveProperty("agentInternalDescription");
	});

	test("upserts a granted private agent user document into Turbopuffer", async () => {
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			directoryAgentSource({
				userId: "user-private",
				isPublic: false,
			}),
		]);
		pushDbResult([{ audienceOrgId: "org-1" }]);

		const result = await syncAgentDirectorySearchDocumentByUserId("user-private");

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
			directoryAgentSource({
				userId: "user-no-member",
				isPublic: false,
			}),
		]);
		pushDbResult([]);

		const result = await syncAgentDirectorySearchDocumentByUserId("user-no-member");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-no-member" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-no-member"] });
	});

	test("deletes the user document when the user is not an agent", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		pushDbResult([
			directoryAgentSource({
				userId: "user-human",
				role: "user",
			}),
		]);
		pushDbResult([]);

		const result = await syncAgentDirectorySearchDocumentByUserId("user-human");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-human" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-human"] });
	});

	test("returns a skipped result when required config is missing", async () => {
		pushDbResult([directoryAgentSource()]);
		pushDbResult([]);
		mockGetMissingTurbopufferConfig.mockReturnValue(["TURBOPUFFER_API_KEY"]);

		const result = await syncAgentDirectorySearchDocumentByUserId("user-1");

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

describe("removeAgentDirectorySearchDocument", () => {
	test("deletes the Turbopuffer document by user id", async () => {
		process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE = "agents-test";

		const result = await removeAgentDirectorySearchDocument("user-9");

		expect(result).toEqual({ ok: true, action: "delete", userId: "user-9" });
		expect(mockNamespace.write).toHaveBeenCalledWith({ deletes: ["user-9"] });
	});
});
