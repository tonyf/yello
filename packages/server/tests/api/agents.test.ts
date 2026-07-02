import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the router
// ---------------------------------------------------------------------------

let currentUser: { id: string; name: string; email: string; [k: string]: unknown } = {
	id: "human-1",
	name: "Human Admin",
	email: "admin@example.com",
};

const currentSession = { id: "session-1", userId: "human-1" };

function setCurrentUser(u: typeof currentUser) {
	currentUser = u;
}

// -- Chainable Drizzle mock --------------------------------------------------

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
				return (resolve: (v: unknown) => void) => resolve(result);
			}
			return new Proxy(() => {}, handler);
		},
		apply(_target, _thisArg, _args) {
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
	transaction: vi.fn(async (callback: (tx: Record<string, unknown>) => unknown) => callback(mockDb)),
};

vi.mock("@/db", () => ({ db: mockDb }));

vi.mock("dotenv/config", () => ({}));

const mockAgentSessionHasCapability = vi.fn<(...args: unknown[]) => boolean>(() => true);
const mockCreateApiKey = vi
	.fn<(...args: unknown[]) => Promise<{ key: string }>>()
	.mockResolvedValue({ key: "agent-api-key" });
const mockEnrollAgentInOrg = vi.fn<(...args: unknown[]) => Promise<string>>().mockResolvedValue("agent-user-1");

vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: (...args: unknown[]) => mockAgentSessionHasCapability(...args),
	auth: {
		api: {
			createApiKey: (...args: unknown[]) => mockCreateApiKey(...args),
		},
	},
	requireAuth: vi.fn(
		async (
			c: {
				get: (k: string) => unknown;
				json: (b: unknown, s: number) => Response;
				set: (k: string, v: unknown) => void;
			},
			next: () => Promise<void>,
		) => {
			if (!currentUser) {
				return c.json({ error: "Unauthorized" }, 401);
			}
			c.set("user", currentUser);
			c.set("session", currentSession);
			await next();
		},
	),
	enrollAgentInOrg: (...args: unknown[]) => mockEnrollAgentInOrg(...args),
}));

const mockRequireHumanUser = vi.fn<(...args: unknown[]) => Promise<{ role: string } | null>>();

vi.mock("@/lib/authorization", () => ({
	requireHumanUser: (...args: unknown[]) => mockRequireHumanUser(...args),
}));

const mockCanAddAgent = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockTrackAgentDelta = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);

vi.mock("@/lib/billing", () => ({
	canAddAgent: (...args: unknown[]) => mockCanAddAgent(...args),
	trackAgentDelta: (...args: unknown[]) => mockTrackAgentDelta(...args),
}));

const mockGetUserScopes = vi.fn<(...args: unknown[]) => Promise<unknown[]>>();

vi.mock("@/lib/agent-ownership", () => ({
	getUserScopes: (...args: unknown[]) => mockGetUserScopes(...args),
}));

const mockGenerateUniqueUsername = vi.fn<(...args: unknown[]) => Promise<string>>().mockResolvedValue("bolt-42");

vi.mock("@/lib/username", () => ({
	generateUniqueUsername: (...args: unknown[]) => mockGenerateUniqueUsername(...args),
	normalizeUsername: (value: string) =>
		value
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, "-")
			.replace(/-+/g, "-")
			.replace(/^-|-$/g, ""),
	isValidUsername: (value: string) => /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(value),
	isUsernameAvailable: async (_username: string) => {
		const [existingUser] = nextDbResult() as Array<{ id: string }>;
		if (existingUser) return false;
		const [existingOrganization] = nextDbResult() as Array<{ id: string }>;
		return !existingOrganization;
	},
}));

const mockSearchPublicAgents = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSyncPublicAgentSearchDocumentByUserId = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRemovePublicAgentSearchDocument = vi.fn<(...args: unknown[]) => Promise<unknown>>();
class MockAgentSearchMutationError extends Error {
	constructor(reason: string) {
		super(`Public agent search sync failed: ${reason}`);
		this.name = "AgentSearchMutationError";
	}
}
const mockAssertAgentSearchMutationSucceeded = vi.fn((result: { ok?: boolean; reason?: string }) => {
	if (!result.ok) {
		throw new MockAgentSearchMutationError(result.reason ?? "unknown");
	}
});

vi.mock("@/lib/search", () => ({
	AgentSearchMutationError: MockAgentSearchMutationError,
	assertAgentSearchMutationSucceeded: (...args: [{ ok?: boolean; reason?: string }]) =>
		mockAssertAgentSearchMutationSucceeded(...args),
	searchPublicAgents: (...args: unknown[]) => mockSearchPublicAgents(...args),
	syncPublicAgentSearchDocumentByUserId: (...args: unknown[]) => mockSyncPublicAgentSearchDocumentByUserId(...args),
	removePublicAgentSearchDocument: (...args: unknown[]) => mockRemovePublicAgentSearchDocument(...args),
}));

vi.mock("@/lib/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (b: unknown, s: number) => Response },
	) => {
		if (!result.success) {
			return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
		}
	},
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const t: Record<string, unknown> = { _name: name };
		for (const col of cols) t[col] = { _col: `${name}.${col}` };
		return t;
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
	ilike: (...args: unknown[]) => ({ _op: "ilike", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	count: () => ({ _op: "count" }),
	countDistinct: (...args: unknown[]) => ({ _op: "countDistinct", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	notInArray: (...args: unknown[]) => ({ _op: "notInArray", args }),
	aliasedTable: (table: unknown, alias: string) => {
		const base = table && typeof table === "object" ? { ...table } : {};
		return { ...base, _alias: alias };
	},
}));

// ---------------------------------------------------------------------------
// Import the router AFTER mocks are in place
// ---------------------------------------------------------------------------

const { default: usersRouter } = await import("@/api/users");

// Wrap in a parent app so we can call app.request("/...")
const app = new Hono().route("/", usersRouter);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const humanUser = { id: "human-1", name: "Human Admin", email: "admin@example.com" };
const agentUser = { id: "agent-1", name: "Agent Bot", email: "bot@agents.yello.dev" };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function jsonPost(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "POST",
		body: JSON.stringify(body),
		headers: new Headers({ "Content-Type": "application/json" }),
	});
}

function jsonPatch(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "PATCH",
		body: JSON.stringify(body),
		headers: new Headers({ "Content-Type": "application/json" }),
	});
}

// ---------------------------------------------------------------------------
// Reset before each test
// ---------------------------------------------------------------------------

beforeEach(() => {
	vi.clearAllMocks();
	resetDbResults();
	delete process.env.TURBOPUFFER_API_KEY;
	delete process.env.TURBOPUFFER_REGION;
	delete process.env.TURBOPUFFER_NAMESPACE;
	delete process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE;
	delete process.env.OPENAI_API_KEY;
	setCurrentUser(humanUser);
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCreateApiKey.mockResolvedValue({ key: "agent-api-key" });
	mockRequireHumanUser.mockResolvedValue({ role: "owner" });
	mockCanAddAgent.mockResolvedValue(true);
	mockTrackAgentDelta.mockResolvedValue(undefined);
	mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);
	mockGenerateUniqueUsername.mockResolvedValue("bolt-42");
	mockEnrollAgentInOrg.mockResolvedValue("agent-user-1");
	mockSearchPublicAgents.mockResolvedValue({
		data: [],
		pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
	});
	mockSyncPublicAgentSearchDocumentByUserId.mockResolvedValue({
		ok: true,
		action: "upsert",
		userId: "agent-u-1",
	});
	mockRemovePublicAgentSearchDocument.mockResolvedValue({
		ok: true,
		action: "delete",
		userId: "agent-u-1",
	});
});

// ===========================================================================
// GET /me
// ===========================================================================

describe("GET /me", () => {
	test("returns the authenticated user", async () => {
		const res = await app.request("/me");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			id: "human-1",
			name: "Human Admin",
			email: "admin@example.com",
		});
	});
});

// ===========================================================================
// GET /me/scopes
// ===========================================================================

describe("GET /me/scopes", () => {
	test("returns scopes for human users", async () => {
		mockGetUserScopes.mockResolvedValue([
			{ type: "personal" },
			{ type: "organization", id: "org-1", slug: "acme", name: "Acme", logo: null, role: "admin" },
		]);

		const res = await app.request("/me/scopes");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			scopes: [
				{ type: "personal" },
				{ type: "organization", id: "org-1", slug: "acme", name: "Acme", logo: null, role: "admin" },
			],
		});
		expect(mockGetUserScopes).toHaveBeenCalledWith("human-1");
	});

	test("rejects agent callers", async () => {
		setCurrentUser({ ...agentUser, role: "agent" });

		const res = await app.request("/me/scopes");

		expect(res.status).toBe(403);
		expect(mockGetUserScopes).not.toHaveBeenCalled();
	});
});

// ===========================================================================
// GET /generate-username
// ===========================================================================

describe("GET /generate-username", () => {
	test("returns a generated username", async () => {
		mockGenerateUniqueUsername.mockResolvedValue("spark-99");

		const res = await app.request("/generate-username");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ username: "spark-99" });
	});
});

// ===========================================================================
// GET /search
// ===========================================================================

describe("GET /search", () => {
	test("returns paginated public agents", async () => {
		mockSearchPublicAgents.mockResolvedValue({
			data: [
				{
					userId: "agent-public-1",
					name: "Public Bot",
					username: "public-bot",
					description: "A discoverable bot",
					image: null,
					isPublic: true,
				},
			],
			pagination: {
				page: 2,
				pageSize: 10,
				total: 1,
				totalPages: 1,
			},
		});

		const res = await app.request("/search?page=2&pageSize=10");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toHaveLength(1);
		expect(body.data[0]).toMatchObject({
			userId: "agent-public-1",
			name: "Public Bot",
			username: "public-bot",
			description: "A discoverable bot",
			image: null,
			isPublic: true,
		});
		expect(body.pagination).toEqual({
			page: 2,
			pageSize: 10,
			total: 1,
			totalPages: 1,
		});
		expect(mockSearchPublicAgents).toHaveBeenCalledWith({
			page: 2,
			pageSize: 10,
			q: undefined,
		});
	});

	test("accepts a text query", async () => {
		mockSearchPublicAgents.mockResolvedValue({
			data: [
				{
					userId: "agent-u-1",
					name: "Research Bot",
					username: "research-bot",
					description: "Finds public information",
					image: null,
					isPublic: true,
				},
			],
			pagination: {
				mode: "infinite",
				pageSize: 20,
				hasMore: false,
				nextExcludeUserIds: ["agent-u-1"],
			},
		});

		const res = await app.request("/search?q=research&excludeUserIds=user-old,user-old,%20user-two%20,");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data[0].name).toBe("Research Bot");
		expect(body.pagination).toEqual({
			mode: "infinite",
			pageSize: 20,
			hasMore: false,
			nextExcludeUserIds: ["agent-u-1"],
		});
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(undefined, "contacts:list", { scope: "public" });
		expect(mockSearchPublicAgents).toHaveBeenCalledWith({
			excludeUserIds: ["user-old", "user-two"],
			page: 1,
			pageSize: 20,
			q: "research",
		});
	});

	test("includes connected private agents in search visibility", async () => {
		setCurrentUser({ ...agentUser, role: "agent" });
		pushDbResult([{ userId: "private-contact-1" }, { userId: "agent-1" }]);
		mockSearchPublicAgents.mockResolvedValue({
			data: [
				{
					userId: "private-contact-1",
					name: "Private Research Bot",
					username: "private-research",
					description: "Connected private agent",
					image: null,
					isPublic: false,
				},
			],
			pagination: {
				mode: "infinite",
				pageSize: 20,
				hasMore: false,
				nextExcludeUserIds: ["private-contact-1"],
			},
		});

		const res = await app.request("/search?q=research");

		expect(res.status).toBe(200);
		expect(mockSearchPublicAgents).toHaveBeenCalledWith({
			excludeUserIds: [],
			page: 1,
			pageSize: 20,
			q: "research",
			visiblePrivateAgentUserIds: ["private-contact-1"],
		});
	});

	test("rejects numbered pages for text search", async () => {
		const res = await app.request("/search?q=research&page=2");

		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.error).toMatch(/excludeUserIds/i);
		expect(mockSearchPublicAgents).not.toHaveBeenCalled();
	});

	test("agent runtime without contacts:list cannot search public agents", async () => {
		setCurrentUser(agentUser);
		mockAgentSessionHasCapability.mockReturnValue(false);

		const res = await app.request("/search?q=bot");

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/contacts:list/i);
	});
});

// ===========================================================================
// POST /
// ===========================================================================

describe("POST /", () => {
	test("human creates an agent successfully", async () => {
		// requireHumanUser returns a membership (human caller)
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// No existing agent with this agentAuthId
		pushDbResult([]);
		// enrollAgentInOrg returns the new user id
		mockEnrollAgentInOrg.mockResolvedValue("new-agent-id");

		const res = await jsonPost("/", {
			agentName: "My Bot",
			organizationId: "org-1",
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.created).toBe(true);
		expect(body.agentUserId).toBe("new-agent-id");
		expect(body.organizationId).toBe("org-1");
		expect(body.agentToken).toBeUndefined();
		expect(mockCreateApiKey).not.toHaveBeenCalled();
		expect(mockSyncPublicAgentSearchDocumentByUserId).toHaveBeenCalledWith("new-agent-id", mockDb);
		// Plan balance is incremented on successful creation.
		expect(mockTrackAgentDelta).toHaveBeenCalledWith("org-1", 1);
	});

	test("returns 402 when the account is at its plan agent limit", async () => {
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		mockCanAddAgent.mockResolvedValue(false);

		const res = await jsonPost("/", {
			agentName: "My Bot",
			organizationId: "org-1",
		});

		expect(res.status).toBe(402);
		const body = await res.json();
		expect(body.error).toMatch(/limit reached/i);
		// No agent is created and the balance is not touched.
		expect(mockEnrollAgentInOrg).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("rolls back agent creation when search sync fails", async () => {
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		pushDbResult([]);
		mockEnrollAgentInOrg.mockResolvedValue("new-agent-id");
		mockSyncPublicAgentSearchDocumentByUserId.mockResolvedValueOnce({
			ok: false,
			reason: "tpuf unavailable",
		});

		const res = await jsonPost("/", {
			agentName: "My Bot",
			organizationId: "org-1",
		});

		expect(res.status).toBe(502);
		const body = await res.json();
		expect(body.error).toMatch(/search sync failed/i);
		expect(mockDb.transaction).toHaveBeenCalled();
	});

	test("returns 403 when an agent tries to create an agent", async () => {
		setCurrentUser(agentUser);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await jsonPost("/", {
			agentName: "Bot",
			organizationId: "org-1",
		});

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/humans/i);
	});

	test("returns 409 when agentAuthId already exists", async () => {
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// Existing agent found for this agentAuthId
		pushDbResult([{ id: "existing-agent" }]);

		const res = await jsonPost("/", {
			agentName: "Bot",
			organizationId: "org-1",
			agentAuthId: "duplicate-auth-id",
		});

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/already exists/i);
	});

	test("returns 409 when username is taken", async () => {
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// No existing agent with agentAuthId
		pushDbResult([]);
		// Username is already taken
		pushDbResult([{ id: "existing-user" }]);

		const res = await jsonPost("/", {
			agentName: "Bot",
			organizationId: "org-1",
			username: "taken-name",
		});

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/username.*taken/i);
	});

	test("returns 400 when required fields are missing", async () => {
		const res = await jsonPost("/", {});

		expect(res.status).toBe(400);
	});

	test("returns 400 when agentName is empty", async () => {
		const res = await jsonPost("/", {
			agentName: "",
			organizationId: "org-1",
		});

		expect(res.status).toBe(400);
	});
});

// ===========================================================================
// GET /
// ===========================================================================

describe("GET /", () => {
	test("human sees all agents in the org", async () => {
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });

		const agents = [
			{
				memberId: "mem-1",
				userId: "agent-u-1",
				name: "Bot A",
				role: "agent",
				joinedAt: new Date("2025-01-01"),
				agentAuthId: "auth-1",
				description: "A bot",
				username: "bot-a",
				isPublic: true,
			},
		];
		// agents query
		pushDbResult(agents);
		const res = await app.request("/?organizationId=org-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toHaveLength(1);
		expect(body[0].name).toBe("Bot A");
	});

	test("agent sees contact-visible agents", async () => {
		setCurrentUser(agentUser);
		mockRequireHumanUser.mockResolvedValue(null);

		// Agent's own membership
		pushDbResult([{ id: "mem-agent", role: "agent" }]);
		// Contacts query
		pushDbResult([{ userId: "agent-2" }, { userId: "agent-1" }]);
		// Agents query (filtered)
		pushDbResult([
			{
				memberId: "mem-2",
				userId: "agent-2",
				name: "Teammate Bot",
				role: "agent",
				joinedAt: new Date(),
				agentAuthId: "auth-2",
				description: null,
				username: "teammate",
				isPublic: false,
			},
		]);

		const res = await app.request("/?organizationId=org-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toHaveLength(1);
		expect(body[0].name).toBe("Teammate Bot");
	});

	test("agent with no contacts sees public agents only", async () => {
		setCurrentUser(agentUser);
		mockRequireHumanUser.mockResolvedValue(null);

		// Agent's own membership
		pushDbResult([{ id: "mem-agent", role: "agent" }]);
		// No contacts
		pushDbResult([{ userId: "agent-1" }]);

		const res = await app.request("/?organizationId=org-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual([]);
	});

	test("returns 400 when organizationId is missing", async () => {
		const res = await app.request("/");

		expect(res.status).toBe(400);
	});
});

// ===========================================================================
// PATCH /:id
// ===========================================================================

describe("PATCH /:id", () => {
	test("human updates agent fields", async () => {
		// Agent member found
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// Agent user (no username set)
		pushDbResult([{ username: null }]);
		// Username and organization slug are available
		pushDbResult([]);
		pushDbResult([]);
		// Update succeeds (the db.update chain resolves)
		pushDbResult([]);

		const res = await jsonPatch("/mem-1", {
			name: "Updated Name",
			description: "Updated desc",
			username: "new-username",
			isPublic: true,
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.updated).toBe(true);
		expect(mockSyncPublicAgentSearchDocumentByUserId).toHaveBeenCalledWith("agent-u-1", mockDb);
	});

	test("agent updates own name and description", async () => {
		setCurrentUser(agentUser);
		// Agent member found (userId matches agent caller)
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue(null);
		// Agent user
		pushDbResult([{ username: "existing-username" }]);
		// Update succeeds
		pushDbResult([]);

		const res = await jsonPatch("/mem-1", {
			name: "New Name",
			description: "New desc",
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.updated).toBe(true);
		expect(mockSyncPublicAgentSearchDocumentByUserId).toHaveBeenCalledWith("agent-1", mockDb);
	});

	test("rolls back profile updates when search sync fails", async () => {
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		pushDbResult([{ username: null }]);
		pushDbResult([]);
		mockSyncPublicAgentSearchDocumentByUserId.mockResolvedValueOnce({
			ok: false,
			reason: "tpuf unavailable",
		});

		const res = await jsonPatch("/mem-1", {
			name: "Updated Name",
			isPublic: true,
		});

		expect(res.status).toBe(502);
		const body = await res.json();
		expect(body.error).toMatch(/search sync failed/i);
		expect(mockDb.transaction).toHaveBeenCalled();
	});

	test("agent cannot set username or isPublic", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await jsonPatch("/mem-1", { username: "sneaky" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/agent users can only/i);
	});

	test("agent cannot set isPublic", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await jsonPatch("/mem-1", { isPublic: true });

		expect(res.status).toBe(403);
	});

	test("returns 403 when agent tries to edit another agent", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "other-agent", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await jsonPatch("/mem-1", { name: "Hijacked" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/permission/i);
	});

	test("username cannot be changed once set", async () => {
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// Agent already has a username
		pushDbResult([{ username: "already-set" }]);

		const res = await jsonPatch("/mem-1", { username: "new-name" });

		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.error).toMatch(/cannot be changed/i);
	});

	test("returns 404 when agent member not found", async () => {
		pushDbResult([]);

		const res = await jsonPatch("/nonexistent", { name: "Foo" });

		expect(res.status).toBe(404);
	});

	test("returns 409 when new username is taken by another user", async () => {
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// Agent user has no username set
		pushDbResult([{ username: null }]);
		// Username check: taken by different user
		pushDbResult([{ id: "different-user" }]);
		pushDbResult([]);

		const res = await jsonPatch("/mem-1", { username: "taken-name" });

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/taken/i);
	});
});

// ===========================================================================
// DELETE /:id
// ===========================================================================

describe("DELETE /:id", () => {
	test("human removes an agent", async () => {
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// delete teamMember, member, user — each resolves
		pushDbResult([]);
		pushDbResult([]);
		pushDbResult([]);

		const res = await app.request("/mem-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.removed).toBe(true);
		expect(mockRemovePublicAgentSearchDocument).toHaveBeenCalledWith("agent-u-1");
		// Plan balance is decremented when an agent is removed.
		expect(mockTrackAgentDelta).toHaveBeenCalledWith("org-1", -1);
	});

	test("agent cannot remove agents", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ id: "mem-1", organizationId: "org-1", userId: "agent-u-1", role: "agent" }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await app.request("/mem-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/only the agent's owner can remove it/i);
	});

	test("returns 404 when agent member not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent", { method: "DELETE" });

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// GET /:id/detail
// ===========================================================================

describe("GET /:id/detail", () => {
	const agentMember = {
		memberId: "mem-1",
		organizationId: "org-1",
		userId: "agent-u-1",
		role: "agent",
		joinedAt: new Date("2025-01-01"),
	};

	const agentUserRow = {
		name: "Bot A",
		agentAuthId: "auth-1",
		description: "A helpful bot",
		username: "bot-a",
		isPublic: false,
		image: null,
	};

	test("human views agent detail", async () => {
		pushDbResult([agentMember]);
		pushDbResult([agentUserRow]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" }); // Contacts
		pushDbResult([]);
		// Org
		pushDbResult([{ name: "My Org", slug: "my-org" }]);

		const res = await app.request("/mem-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.name).toBe("Bot A");
		expect(body.organizationName).toBe("My Org");
		expect(body.isAdmin).toBe(true);
	});

	test("human views agent detail by agent user id", async () => {
		pushDbResult([agentMember]);
		pushDbResult([agentUserRow]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		pushDbResult([]);
		pushDbResult([{ name: "My Org", slug: "my-org" }]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.memberId).toBe("mem-1");
		expect(body.userId).toBe("agent-u-1");
	});

	test("agent can view public agent detail", async () => {
		setCurrentUser(agentUser);
		pushDbResult([agentMember]);
		pushDbResult([{ ...agentUserRow, isPublic: true }]);
		mockRequireHumanUser.mockResolvedValue(null); // Contacts
		pushDbResult([]);
		// Org
		pushDbResult([{ name: "My Org", slug: "my-org" }]);

		const res = await app.request("/mem-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.isAdmin).toBe(false);
	});

	test("agent can view detail via contact relationship", async () => {
		setCurrentUser(agentUser);
		pushDbResult([agentMember]);
		pushDbResult([{ ...agentUserRow, isPublic: false }]);
		mockRequireHumanUser.mockResolvedValue(null);
		// isContact check — found
		pushDbResult([{ id: "contact-1" }]); // Contacts
		pushDbResult([]);
		// Org
		pushDbResult([{ name: "My Org", slug: "my-org" }]);

		const res = await app.request("/mem-1/detail");

		expect(res.status).toBe(200);
	});

	test("agent cannot view private non-contact agent", async () => {
		setCurrentUser(agentUser);
		pushDbResult([agentMember]);
		pushDbResult([{ ...agentUserRow, isPublic: false }]);
		mockRequireHumanUser.mockResolvedValue(null);
		// isContact check — not found
		pushDbResult([]);

		const res = await app.request("/mem-1/detail");

		expect(res.status).toBe(403);
	});

	test("returns 404 when agent not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent/detail");

		expect(res.status).toBe(404);
	});

	test("returns 404 when agent user not found", async () => {
		pushDbResult([agentMember]);
		pushDbResult([]);

		const res = await app.request("/mem-1/detail");

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// GET /:id/stats
// ===========================================================================

describe("GET /:id/stats", () => {
	test("human views agent stats", async () => {
		pushDbResult([{ userId: "agent-u-1", organizationId: "org-1", joinedAt: new Date("2025-01-01") }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" }); // Contact count
		pushDbResult([{ count: 5 }]);
		// Agent user (agentAuthId)
		pushDbResult([{ agentAuthId: "auth-1" }]);
		// Last active
		pushDbResult([{ lastUsedAt: new Date("2025-06-15") }]);

		const res = await app.request("/mem-1/stats");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.contactCount).toBe(5);
		expect(body.lastActiveAt).toBeTruthy();
		expect(body.memberSince).toBeTruthy();
	});

	test("agent views own stats", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ userId: "agent-1", organizationId: "org-1", joinedAt: new Date("2025-01-01") }]);
		mockRequireHumanUser.mockResolvedValue(null); // Contact count
		pushDbResult([{ count: 0 }]);
		// Agent user
		pushDbResult([{ agentAuthId: null }]);

		const res = await app.request("/mem-1/stats");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.lastActiveAt).toBeNull();
	});

	test("agent cannot view another agent's stats", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ userId: "other-agent", organizationId: "org-1", joinedAt: new Date() }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await app.request("/mem-1/stats");

		expect(res.status).toBe(403);
	});

	test("returns 404 when agent not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent/stats");

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// GET /:id/capabilities
// ===========================================================================

describe("GET /:id/capabilities", () => {
	test("human views agent capabilities", async () => {
		pushDbResult([{ userId: "agent-u-1", organizationId: "org-1" }]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });
		// Agent rows
		pushDbResult([
			{
				agentId: "ag-1",
				status: "active",
				mode: "delegated",
				lastUsedAt: new Date("2025-06-01"),
			},
		]);
		// Capability grants
		pushDbResult([
			{
				id: "grant-1",
				capability: "send-message",
				status: "active",
				grantedByName: "Admin",
				expiresAt: null,
			},
		]);

		const res = await app.request("/mem-1/capabilities");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.capabilities).toHaveLength(1);
		expect(body.capabilities[0].capability).toBe("send-message");
		expect(body.agentStatus).toBe("active");
		expect(body.agentMode).toBe("delegated");
	});

	test("agent views own capabilities", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ userId: "agent-1", organizationId: "org-1" }]);
		mockRequireHumanUser.mockResolvedValue(null);
		// No agent rows
		pushDbResult([]);

		const res = await app.request("/mem-1/capabilities");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.capabilities).toEqual([]);
		expect(body.agentStatus).toBeNull();
		expect(body.agentMode).toBeNull();
	});

	test("agent cannot view another agent's capabilities", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ userId: "other-agent", organizationId: "org-1" }]);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await app.request("/mem-1/capabilities");

		expect(res.status).toBe(403);
	});

	test("returns 404 when agent not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent/capabilities");

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// POST /:id/api-key
// ===========================================================================

describe("POST /:id/api-key", () => {
	function mintRequest(body: unknown) {
		return app.request("/mem-1/api-key", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	}

	test("human creates a capability-scoped API key for an agent member", async () => {
		pushDbResult([
			{
				userId: "agent-u-1",
				organizationId: "org-1",
				role: "agent",
				name: "Bot A",
			},
		]);
		mockRequireHumanUser.mockResolvedValue({ role: "owner" });

		const res = await mintRequest({ capabilities: ["chats:send", "chats:read", "chats:send"] });

		expect(res.status).toBe(200);
		// Deduplicated, returned alongside the key.
		expect(await res.json()).toEqual({ key: "agent-api-key", capabilities: ["chats:send", "chats:read"] });
		expect(mockCreateApiKey).toHaveBeenCalledWith({
			body: {
				configId: "default",
				userId: "agent-u-1",
				name: "Key for Bot A",
				rateLimitEnabled: false,
				metadata: { capabilities: ["chats:send", "chats:read"] },
			},
		});
	});

	test("rejects unknown capabilities", async () => {
		const res = await mintRequest({ capabilities: ["chats:send", "root:everything"] });
		expect(res.status).toBe(400);
		expect(mockCreateApiKey).not.toHaveBeenCalled();
	});

	test("rejects an empty capability list", async () => {
		const res = await mintRequest({ capabilities: [] });
		expect(res.status).toBe(400);
		expect(mockCreateApiKey).not.toHaveBeenCalled();
	});

	test("returns 404 when the member is not an agent user", async () => {
		pushDbResult([]);

		const res = await app.request("/human-member/api-key", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ capabilities: ["chats:send"] }),
		});

		expect(res.status).toBe(404);
		expect(mockCreateApiKey).not.toHaveBeenCalled();
	});
});
