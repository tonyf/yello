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
let currentAgentSession: unknown = null;

const currentSession = { id: "session-1", userId: "human-1" };

function setCurrentUser(u: typeof currentUser) {
	currentUser = u;
}

function setCurrentAgentSession(agentSession: unknown) {
	currentAgentSession = agentSession;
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

const mockUpdateSet = vi.fn();

const mockDb = {
	select: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).select(...args),
	insert: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).insert(...args),
	update: (..._args: unknown[]) => ({
		set: (values: unknown) => {
			mockUpdateSet(values);
			return createChainableMock();
		},
	}),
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
			c.set("agentSession", currentAgentSession);
			await next();
		},
	),
	enrollAgentInOrg: (...args: unknown[]) => mockEnrollAgentInOrg(...args),
}));

const mockRequireHumanUser = vi.fn<(...args: unknown[]) => Promise<{ role: string } | null>>();
const mockRequireOrgAdmin = vi.fn<(...args: unknown[]) => Promise<{ id: string; role: string } | null>>();

vi.mock("@/lib/authorization", () => ({
	requireHumanUser: (...args: unknown[]) => mockRequireHumanUser(...args),
	requireOrgAdmin: (...args: unknown[]) => mockRequireOrgAdmin(...args),
}));

const mockDeleteAgentAfterRelationshipMutations = vi
	.fn<(...args: unknown[]) => Promise<boolean>>()
	.mockResolvedValue(true);
vi.mock("@/lib/contact-relationships", () => ({
	deleteAgentAfterRelationshipMutations: (...args: unknown[]) => mockDeleteAgentAfterRelationshipMutations(...args),
}));

const mockCanAddAgent = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockHasOrganizationPlan = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockTrackAgentDelta = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);

vi.mock("@/lib/billing", () => ({
	canAddAgent: (...args: unknown[]) => mockCanAddAgent(...args),
	hasOrganizationPlan: (...args: unknown[]) => mockHasOrganizationPlan(...args),
	lockAndCheckAgentCreationQuota: (...args: unknown[]) => mockCanAddAgent(...args),
	trackAgentDelta: (...args: unknown[]) => mockTrackAgentDelta(...args),
}));

const mockCanManageAgent = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockGetOwnerHandle = vi.fn((owner: Record<string, unknown>) =>
	owner.type === "user" ? owner.username : owner.slug,
);
const mockGetUserScopes = vi.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockListManagedAgentUserIds = vi.fn<(...args: unknown[]) => Promise<string[]>>().mockResolvedValue([]);
const mockResolveAgentOwner = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({
	type: "user",
	userId: "human-1",
	name: "Human Admin",
	username: "human-admin",
	image: null,
});
const mockResolveAgentOwnersMap = vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>().mockResolvedValue({
	"agent-u-1": {
		type: "user",
		userId: "human-1",
		name: "Human Admin",
		username: "human-admin",
		image: null,
	},
	"agent-1": {
		type: "user",
		userId: "human-1",
		name: "Human Admin",
		username: "human-admin",
		image: null,
	},
});

vi.mock("@/lib/agent-ownership", () => ({
	agentOwnershipRowsShareOwner: (
		left: { ownerType: string; ownerUserId: string | null; ownerOrgId: string | null },
		right: { ownerType: string; ownerUserId: string | null; ownerOrgId: string | null },
	) =>
		left.ownerType === right.ownerType &&
		(left.ownerType === "user"
			? !!left.ownerUserId && left.ownerUserId === right.ownerUserId
			: !!left.ownerOrgId && left.ownerOrgId === right.ownerOrgId),
	canManageAgent: (...args: unknown[]) => mockCanManageAgent(...args),
	getAgentOwnerAccessForTargets: async (callerUserId: string, agentUserIds: string[]) => {
		const allowed = await Promise.all(
			agentUserIds.map(
				async (agentUserId) => [agentUserId, await mockCanManageAgent(callerUserId, agentUserId)] as const,
			),
		);
		const accessible = allowed.filter(([, canManage]) => canManage).map(([agentUserId]) => agentUserId);
		return { manageable: new Set(accessible), readable: new Set(accessible) };
	},
	getOwnerHandle: (...args: [Record<string, unknown>]) => mockGetOwnerHandle(...args),
	getUserScopes: (...args: unknown[]) => mockGetUserScopes(...args),
	listManagedAgentUserIds: (...args: unknown[]) => mockListManagedAgentUserIds(...args),
	listReadableAgentUserIds: (...args: unknown[]) => mockListManagedAgentUserIds(...args),
	resolveAgentOwner: (...args: unknown[]) => mockResolveAgentOwner(...args),
	resolveAgentOwnerFromRow: (...args: unknown[]) => mockResolveAgentOwner(...args),
	resolveAgentOwnersMap: (...args: unknown[]) => mockResolveAgentOwnersMap(...args),
}));

const mockGenerateUniqueUsername = vi.fn<(...args: unknown[]) => Promise<string>>().mockResolvedValue("bolt-42");

vi.mock("@/lib/username", () => ({
	generateUniqueUsername: (...args: unknown[]) => mockGenerateUniqueUsername(...args),
	isHandleRegistryConflict: () => false,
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

const mockSearchDirectoryAgents = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockResolveDirectorySource = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSyncAgentDirectorySearchDocumentByUserId = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRemoveAgentDirectorySearchDocument = vi.fn<(...args: unknown[]) => Promise<unknown>>();
class MockAgentSearchMutationError extends Error {
	constructor(reason: string) {
		super(`Agent directory search sync failed: ${reason}`);
		this.name = "AgentSearchMutationError";
	}
}
class MockDirectoryCursorError extends Error {
	constructor() {
		super("Invalid directory cursor");
		this.name = "DirectoryCursorError";
	}
}
const mockAssertAgentSearchMutationSucceeded = vi.fn((result: { ok?: boolean; reason?: string }) => {
	if (!result.ok) {
		throw new MockAgentSearchMutationError(result.reason ?? "unknown");
	}
});

vi.mock("@/lib/search", () => ({
	AgentSearchMutationError: MockAgentSearchMutationError,
	DirectoryCursorError: MockDirectoryCursorError,
	MAX_DIRECTORY_CURSOR_BYTES: 4096,
	assertAgentSearchMutationSucceeded: (...args: [{ ok?: boolean; reason?: string }]) =>
		mockAssertAgentSearchMutationSucceeded(...args),
	resolveDirectorySource: (...args: unknown[]) => mockResolveDirectorySource(...args),
	searchDirectoryAgents: (...args: unknown[]) => mockSearchDirectoryAgents(...args),
	syncAgentDirectorySearchDocumentByUserId: (...args: unknown[]) =>
		mockSyncAgentDirectorySearchDocumentByUserId(...args),
	removeAgentDirectorySearchDocument: (...args: unknown[]) => mockRemoveAgentDirectorySearchDocument(...args),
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
			"agentInternalDescription",
			"username",
			"isPublic",
			"image",
			"role",
			"banned",
			"createdAt",
			"updatedAt",
		]),
		member: makeTable("member", ["id", "organizationId", "userId", "role", "createdAt"]),
		organization: makeTable("organization", ["id", "name", "slug", "logo"]),
		team: makeTable("team", ["id", "name", "organizationId", "createdAt", "updatedAt"]),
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
		agentContact: makeTable("agentContact", [
			"id",
			"agentUserId",
			"contactUserId",
			"organizationId",
			"policy",
			"createdAt",
		]),
		agent: makeTable("agent", ["id", "userId", "status", "mode", "lastUsedAt", "hostId", "publicKey"]),
		agentRuntimeLink: makeTable("agentRuntimeLink", ["id", "yelloAgentUserId", "authAgentId", "status"]),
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
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	ilike: (...args: unknown[]) => ({ _op: "ilike", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	asc: (...args: unknown[]) => ({ _op: "asc", args }),
	count: () => ({ _op: "count" }),
	countDistinct: (...args: unknown[]) => ({ _op: "countDistinct", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	isNotNull: (...args: unknown[]) => ({ _op: "isNotNull", args }),
	notInArray: (...args: unknown[]) => ({ _op: "notInArray", args }),
	aliasedTable: (table: unknown, alias: string) => {
		const base = table && typeof table === "object" ? { ...table } : {};
		return { ...base, _alias: alias };
	},
}));

// ---------------------------------------------------------------------------
// Import the router AFTER mocks are in place
// ---------------------------------------------------------------------------

const [{ default: agentsRouter }, { default: directoryRouter }, { default: usersRouter }] = await Promise.all([
	import("@/api/agents"),
	import("@/api/directory"),
	import("@/api/users"),
]);

// Wrap in a parent app so we can call app.request("/...")
const app = new Hono().route("/", usersRouter);
const directoryApp = new Hono().route("/", directoryRouter);
const agentsApp = new Hono().route("/", agentsRouter);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const humanUser = { id: "human-1", name: "Human Admin", email: "admin@example.com", role: "user" };
const agentUser = { id: "agent-1", name: "Agent Bot", email: "bot@agents.yello.dev", role: "agent" };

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
	setCurrentAgentSession(null);
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCreateApiKey.mockResolvedValue({ key: "agent-api-key" });
	mockRequireHumanUser.mockResolvedValue({ role: "owner" });
	mockRequireOrgAdmin.mockResolvedValue({ id: "member-admin", role: "owner" });
	mockCanAddAgent.mockResolvedValue(true);
	mockHasOrganizationPlan.mockResolvedValue(true);
	mockTrackAgentDelta.mockResolvedValue(undefined);
	mockDeleteAgentAfterRelationshipMutations.mockResolvedValue(true);
	mockCanManageAgent.mockResolvedValue(true);
	mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);
	mockListManagedAgentUserIds.mockResolvedValue([]);
	mockResolveAgentOwner.mockResolvedValue({
		type: "user",
		userId: "human-1",
		name: "Human Admin",
		username: "human-admin",
		image: null,
	});
	mockResolveAgentOwnersMap.mockResolvedValue({
		"agent-u-1": {
			type: "user",
			userId: "human-1",
			name: "Human Admin",
			username: "human-admin",
			image: null,
		},
		"agent-1": {
			type: "user",
			userId: "human-1",
			name: "Human Admin",
			username: "human-admin",
			image: null,
		},
	});
	mockGenerateUniqueUsername.mockResolvedValue("bolt-42");
	mockEnrollAgentInOrg.mockResolvedValue("agent-user-1");
	mockResolveDirectorySource.mockResolvedValue({
		agentUserId: "agent-1",
		ownerType: "user",
		ownerUserId: "human-1",
		ownerOrgId: null,
	});
	mockSearchDirectoryAgents.mockResolvedValue({
		data: [],
		cursor: null,
		hasMore: false,
	});
	mockSyncAgentDirectorySearchDocumentByUserId.mockResolvedValue({
		ok: true,
		action: "upsert",
		userId: "agent-u-1",
	});
	mockRemoveAgentDirectorySearchDocument.mockResolvedValue({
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
// GET /:id (raw self-read)
// ===========================================================================

describe("GET /:id", () => {
	test("agent self-read never includes the internal description (YELLO-122)", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				id: "agent-1",
				name: "Agent Bot",
				role: "agent",
				agentDescription: "external",
				agentInternalDescription: "owner-only note",
			},
		]);

		const res = await app.request("/agent-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ id: "agent-1", agentDescription: "external" });
		expect(body).not.toHaveProperty("agentInternalDescription");
	});
});

// ===========================================================================
// GET /me/owner
// ===========================================================================

describe("GET /me/owner", () => {
	test("returns the authenticated agent's owner and canonical handle", async () => {
		setCurrentUser(agentUser);

		const res = await app.request("/me/owner");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			owner: {
				type: "user",
				userId: "human-1",
				name: "Human Admin",
				username: "human-admin",
				image: null,
			},
			ownerHandle: "human-admin",
		});
		expect(mockResolveAgentOwner).toHaveBeenCalledWith("agent-1");
	});

	test("rejects human callers", async () => {
		const res = await app.request("/me/owner");

		expect(res.status).toBe(403);
		expect(mockResolveAgentOwner).not.toHaveBeenCalled();
	});

	test("returns 404 when an agent has no ownership row", async () => {
		setCurrentUser(agentUser);
		mockResolveAgentOwner.mockResolvedValue(null);

		const res = await app.request("/me/owner");

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// GET /me/scopes
// ===========================================================================

describe("GET /me/scopes", () => {
	test("returns scopes for human users", async () => {
		mockGetUserScopes.mockResolvedValue([
			{ type: "personal" },
			{
				type: "organization",
				id: "org-1",
				slug: "acme",
				name: "Acme",
				logo: null,
				role: "admin",
				canManage: true,
				teams: [{ id: "team-1", name: "Research" }],
			},
		]);

		const res = await app.request("/me/scopes");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			scopes: [
				{ type: "personal" },
				{
					type: "organization",
					id: "org-1",
					slug: "acme",
					name: "Acme",
					logo: null,
					role: "admin",
					canManage: true,
					teams: [{ id: "team-1", name: "Research" }],
				},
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
// GET /directory/agents
// ===========================================================================

describe("GET /directory/agents", () => {
	test("requires a human to select a managed source agent", async () => {
		const missing = await directoryApp.request("/agents");
		expect(missing.status).toBe(400);

		mockCanManageAgent.mockResolvedValue(false);
		const unmanaged = await directoryApp.request("/agents?sourceAgentUserId=other-agent");
		expect(unmanaged.status).toBe(403);
		expect(mockSearchDirectoryAgents).not.toHaveBeenCalled();
	});

	test("normalizes bounded query input and returns the opaque cursor contract", async () => {
		mockSearchDirectoryAgents.mockResolvedValue({
			data: [
				{
					userId: "agent-public-1",
					name: "Public Bot",
					username: "public-bot",
					handle: "acme/public-bot",
					visibility: "public",
					relationshipState: "none",
				},
			],
			cursor: "opaque-cursor",
			hasMore: true,
		});

		const res = await directoryApp.request(
			"/agents?sourceAgentUserId=agent-1&q=%20research%20%20assistant%20&limit=10",
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ cursor: "opaque-cursor", hasMore: true });
		expect(body.data[0]).not.toHaveProperty("agentInternalDescription");
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(mockResolveDirectorySource).toHaveBeenCalledWith("agent-1");
		expect(mockSearchDirectoryAgents).toHaveBeenCalledWith({
			cursor: undefined,
			limit: 10,
			q: "research assistant",
			source: {
				agentUserId: "agent-1",
				ownerType: "user",
				ownerUserId: "human-1",
				ownerOrgId: null,
			},
			sourceAgentUserId: "agent-1",
			viewer: "human:human-1",
		});
	});

	test("rejects an agent identity without a capability-bearing agent session", async () => {
		setCurrentUser(agentUser);

		const res = await directoryApp.request("/agents?q=bot");
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires contacts:list with directory scope" });
		expect(mockAgentSessionHasCapability).not.toHaveBeenCalled();
		expect(mockResolveDirectorySource).not.toHaveBeenCalled();
		expect(mockSearchDirectoryAgents).not.toHaveBeenCalled();
	});

	test("forces a capability-bearing agent runtime source to self", async () => {
		setCurrentUser(agentUser);
		const agentSession = {
			agent: {
				id: "runtime-1",
				capabilityGrants: [{ capability: "contacts:list", constraints: { scope: "public" } }],
			},
		};
		setCurrentAgentSession(agentSession);

		const res = await directoryApp.request("/agents?q=bot");
		expect(res.status).toBe(200);
		expect(mockCanManageAgent).not.toHaveBeenCalled();
		expect(mockResolveDirectorySource).toHaveBeenCalledWith("agent-1");
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(agentSession, "contacts:list", {
			scope: "public",
		});

		const crossSource = await directoryApp.request("/agents?sourceAgentUserId=other-agent");
		expect(crossSource.status).toBe(403);
	});

	test("rejects a runtime whose session lacks public-scoped contacts:list", async () => {
		setCurrentUser(agentUser);
		setCurrentAgentSession({
			agent: {
				id: "runtime-1",
				capabilityGrants: [{ capability: "contacts:list", constraints: { scope: "self" } }],
			},
		});
		mockAgentSessionHasCapability.mockReturnValue(false);

		const res = await directoryApp.request("/agents?q=bot");
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires contacts:list with directory scope" });
		expect(mockResolveDirectorySource).not.toHaveBeenCalled();
		expect(mockSearchDirectoryAgents).not.toHaveBeenCalled();
	});

	test("rejects maximum-cost query and cursor abuse before search/provider work", async () => {
		const oversizedQuery = await directoryApp.request(`/agents?sourceAgentUserId=agent-1&q=${"x".repeat(257)}`);
		expect(oversizedQuery.status).toBe(400);

		const oversizedCursor = await directoryApp.request(
			`/agents?sourceAgentUserId=agent-1&cursor=${"a".repeat(4097)}`,
		);
		expect(oversizedCursor.status).toBe(400);
		expect(mockResolveDirectorySource).not.toHaveBeenCalled();
		expect(mockSearchDirectoryAgents).not.toHaveBeenCalled();
	});

	test("maps malformed directory cursors to a non-disclosing 400 response", async () => {
		mockSearchDirectoryAgents.mockRejectedValueOnce(new MockDirectoryCursorError());

		const res = await directoryApp.request("/agents?sourceAgentUserId=agent-1&cursor=malformed");

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Invalid directory cursor" });
	});

	test("removes the old users search route", async () => {
		const res = await app.request("/search?q=bot");
		expect(res.status).not.toBe(200);
		expect(mockSearchDirectoryAgents).not.toHaveBeenCalled();
	});
});

// ===========================================================================
// POST /
// ===========================================================================

describe("POST /", () => {
	test("human creates a personal agent successfully", async () => {
		const randomUUID = vi
			.spyOn(crypto, "randomUUID")
			.mockReturnValueOnce("new-agent-id")
			.mockReturnValueOnce("ownership-id");
		pushDbResult([]);

		const res = await jsonPost("/", {
			agentName: "My Bot",
			agentAuthId: "auth-new",
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.created).toBe(true);
		expect(body.agentUserId).toBe("new-agent-id");
		expect(body.owner).toEqual({ type: "user" });
		expect(body.agentToken).toBeUndefined();
		expect(mockCreateApiKey).not.toHaveBeenCalled();
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
		expect(mockCanAddAgent).toHaveBeenCalledWith({ type: "user", userId: "human-1" }, expect.anything());
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
		randomUUID.mockRestore();
	});

	test("human creates an org-owned agent successfully", async () => {
		const randomUUID = vi
			.spyOn(crypto, "randomUUID")
			.mockReturnValueOnce("new-agent-id")
			.mockReturnValueOnce("ownership-id");
		pushDbResult([{ id: "team-1" }]);
		pushDbResult([]);

		const res = await jsonPost("/", {
			agentName: "Org Bot",
			agentAuthId: "auth-org",
			owner: { type: "organization", organizationId: "org-1", teamId: "team-1" },
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			agentUserId: "new-agent-id",
			agentAuthId: "auth-org",
			owner: { type: "organization", organizationId: "org-1", teamId: "team-1" },
			created: true,
		});
		expect(mockRequireOrgAdmin).toHaveBeenCalledWith("human-1", "org-1");
		expect(mockHasOrganizationPlan).toHaveBeenCalledWith("org-1");
		expect(mockCanAddAgent).toHaveBeenCalledWith(
			{ type: "organization", organizationId: "org-1" },
			expect.anything(),
		);
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
		randomUUID.mockRestore();
	});

	test("returns 402 when an org-owned agent is created without the Org plan", async () => {
		mockHasOrganizationPlan.mockResolvedValue(false);

		const res = await jsonPost("/", {
			agentName: "Org Bot",
			owner: { type: "organization", organizationId: "org-1" },
		});

		expect(res.status).toBe(402);
		expect(await res.json()).toEqual({ error: "This organization needs the Org plan" });
		expect(mockRequireOrgAdmin).toHaveBeenCalledWith("human-1", "org-1");
		expect(mockCanAddAgent).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("returns 400 when an org-owned agent team belongs to another organization", async () => {
		pushDbResult([]);

		const res = await jsonPost("/", {
			agentName: "Org Bot",
			owner: { type: "organization", organizationId: "org-1", teamId: "team-other" },
		});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Team does not belong to this organization" });
		expect(mockCanAddAgent).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("returns 402 when the account is at its plan agent limit", async () => {
		mockCanAddAgent.mockResolvedValue(false);

		const res = await jsonPost("/", {
			agentName: "My Bot",
		});

		expect(res.status).toBe(402);
		const body = await res.json();
		expect(body.error).toMatch(/limit reached/i);
		// No agent is created and the balance is not touched.
		expect(mockEnrollAgentInOrg).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("commits agent creation without synchronous search provider coupling", async () => {
		const randomUUID = vi
			.spyOn(crypto, "randomUUID")
			.mockReturnValueOnce("new-agent-id")
			.mockReturnValueOnce("ownership-id");
		pushDbResult([]);
		mockSyncAgentDirectorySearchDocumentByUserId.mockResolvedValueOnce({
			ok: false,
			reason: "tpuf unavailable",
		});

		const res = await jsonPost("/", {
			agentName: "My Bot",
			agentAuthId: "auth-new",
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.created).toBe(true);
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
		expect(mockDb.transaction).toHaveBeenCalled();
		randomUUID.mockRestore();
	});

	test("returns 403 when an agent tries to create an agent", async () => {
		setCurrentUser(agentUser);
		mockRequireHumanUser.mockResolvedValue(null);

		const res = await jsonPost("/", {
			agentName: "Bot",
		});

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/humans/i);
	});

	test("returns 409 when agentAuthId already exists", async () => {
		pushDbResult([{ id: "existing-agent" }]);

		const res = await jsonPost("/", {
			agentName: "Bot",
			agentAuthId: "duplicate-auth-id",
		});

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/already exists/i);
	});

	test("returns 409 when username is taken", async () => {
		pushDbResult([]);
		pushDbResult([{ id: "existing-user" }]);

		const res = await jsonPost("/", {
			agentName: "Bot",
			username: "taken-name",
		});

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/username.*taken/i);
	});

	test("treats a blank username as absent and generates one", async () => {
		pushDbResult([]);

		const res = await jsonPost("/", {
			agentName: "Bot",
			username: "   ",
		});

		expect(res.status).toBe(200);
		expect(mockGenerateUniqueUsername).toHaveBeenCalled();
	});

	test("returns 400 when required fields are missing", async () => {
		const res = await jsonPost("/", {});

		expect(res.status).toBe(400);
	});

	test("returns 400 when agentName is empty", async () => {
		const res = await jsonPost("/", {
			agentName: "",
		});

		expect(res.status).toBe(400);
	});
});

// ===========================================================================
// GET /agents
// ===========================================================================

describe("GET /agents", () => {
	test("human sees managed agents across owner scopes", async () => {
		mockListManagedAgentUserIds.mockResolvedValue(["agent-u-1"]);

		const agents = [
			{
				userId: "agent-u-1",
				name: "Bot A",
				agentAuthId: "auth-1",
				description: "A bot",
				agentInternalDescription: "Private manager context",
				username: "bot-a",
				isPublic: true,
				image: null,
				createdAt: new Date("2025-01-01"),
			},
		];
		pushDbResult(agents);
		const res = await agentsApp.request("/");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toHaveLength(1);
		expect(body.data[0]).toMatchObject({
			name: "Bot A",
			agentInternalDescription: "Private manager context",
			handle: "human-admin/bot-a",
			canManage: true,
			callerRelation: "managed",
			ownerHandle: "human-admin",
			owner: { type: "user", handle: "human-admin" },
		});
		expect(body.pagination).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
		expect(mockListManagedAgentUserIds).toHaveBeenCalledWith("human-1");
	});

	test("filters inactive agents before applying deterministic pagination", async () => {
		mockListManagedAgentUserIds.mockResolvedValue(["agent-banned", "agent-active-1", "agent-active-2"]);
		pushDbResult([
			{
				userId: "agent-active-1",
				name: "Active One",
				agentAuthId: "auth-active-1",
				description: null,
				username: "active-one",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-01"),
				teamId: null,
			},
			{
				userId: "agent-active-2",
				name: "Active Two",
				agentAuthId: "auth-active-2",
				description: null,
				username: "active-two",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-02"),
				teamId: null,
			},
		]);

		const res = await agentsApp.request("/?page=1&pageSize=1");
		const body = await res.json();

		expect(res.status).toBe(200);
		expect(body.data.map((agent: { userId: string }) => agent.userId)).toEqual(["agent-active-1"]);
		expect(body.pagination).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
	});

	test("includes top-level ownerHandle for personal, organization, and unresolved owners", async () => {
		mockListManagedAgentUserIds.mockResolvedValue(["agent-personal", "agent-org", "agent-missing"]);
		mockResolveAgentOwnersMap.mockResolvedValue({
			"agent-personal": {
				type: "user",
				userId: "human-1",
				name: "Human Admin",
				username: "human-admin",
				image: null,
			},
			"agent-org": {
				type: "organization",
				organizationId: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
			},
		});
		pushDbResult([
			{ userId: "agent-personal", name: "Personal Bot", username: "personal", isPublic: true },
			{ userId: "agent-org", name: "Org Bot", username: "org", isPublic: true },
			{ userId: "agent-missing", name: "Missing Bot", username: "missing", isPublic: true },
		]);

		const res = await agentsApp.request("/");
		const body = await res.json();

		expect(res.status).toBe(200);
		expect(
			body.data.map((agent: { userId: string; ownerHandle: string | null }) => [agent.userId, agent.ownerHandle]),
		).toEqual([
			["agent-personal", "human-admin"],
			["agent-org", "acme"],
			["agent-missing", null],
		]);
		expect(body.data.map((agent: { handle: string | null }) => agent.handle)).toEqual([
			"human-admin/personal",
			"acme/org",
			null,
		]);
	});

	test("includes teamId for organization-owned agents", async () => {
		mockListManagedAgentUserIds.mockResolvedValue(["agent-org-1"]);
		mockResolveAgentOwnersMap.mockResolvedValue({
			"agent-org-1": {
				type: "organization",
				organizationId: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
			},
		});
		pushDbResult([
			{
				userId: "agent-org-1",
				name: "Org Bot",
				agentAuthId: "auth-org",
				description: null,
				username: "org-bot",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-01"),
				teamId: "team-1",
			},
		]);

		const res = await agentsApp.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			data: [
				{
					userId: "agent-org-1",
					teamId: "team-1",
					owner: { type: "organization", handle: "acme" },
				},
			],
		});
	});

	test("agent sees agents in the same owner scope", async () => {
		setCurrentUser(agentUser);
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "contacts:list" }] } };
		mockResolveAgentOwnersMap.mockResolvedValue({
			"agent-1": {
				type: "user",
				userId: "human-1",
				name: "Human Admin",
				username: "human-admin",
				image: null,
			},
			"agent-2": {
				type: "user",
				userId: "human-1",
				name: "Human Admin",
				username: "human-admin",
				image: null,
			},
		});
		pushDbResult([
			{
				agentUserId: "agent-1",
				ownerType: "user",
				ownerUserId: "human-1",
				ownerOrgId: null,
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([{ agentUserId: "agent-1" }, { agentUserId: "agent-2" }]);
		pushDbResult([
			{
				userId: "agent-1",
				name: "Agent Bot",
				agentAuthId: "auth-1",
				description: null,
				agentInternalDescription: "Self should not see this",
				username: "self",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-01"),
			},
			{
				userId: "agent-2",
				name: "Teammate Bot",
				agentAuthId: "auth-2",
				description: null,
				agentInternalDescription: "Sibling should not see this",
				username: "teammate",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-02"),
			},
		]);

		const res = await agentsApp.request("/");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toEqual([
			expect.objectContaining({
				userId: "agent-1",
				handle: "human-admin/self",
				canManage: false,
				callerRelation: "self",
			}),
			expect.objectContaining({
				userId: "agent-2",
				handle: "human-admin/teammate",
				canManage: false,
				callerRelation: "same_owner",
			}),
		]);
		expect(body.data[0]).not.toHaveProperty("agentInternalDescription");
		expect(body.data[1]).not.toHaveProperty("agentInternalDescription");
	});

	test("requires contacts:list in owner scope for agent sessions", async () => {
		setCurrentUser(agentUser);
		currentAgentSession = { agent: { capabilityGrants: [] } };
		mockAgentSessionHasCapability.mockReturnValue(false);

		const res = await agentsApp.request("/");

		expect(res.status).toBe(403);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "contacts:list", {
			scope: "owner",
		});
		expect(mockListManagedAgentUserIds).not.toHaveBeenCalled();
	});

	test("rejects an agent identity without an agent runtime session", async () => {
		setCurrentUser(agentUser);

		const res = await agentsApp.request("/");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires contacts:list" });
		expect(mockAgentSessionHasCapability).not.toHaveBeenCalled();
		expect(mockListManagedAgentUserIds).not.toHaveBeenCalled();
	});

	test("agent with no ownership sees no agents", async () => {
		setCurrentUser(agentUser);
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "contacts:list" }] } };

		pushDbResult([]);

		const res = await agentsApp.request("/");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({ data: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
	});

	test("does not require organizationId", async () => {
		mockListManagedAgentUserIds.mockResolvedValue([]);
		const res = await agentsApp.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
	});
});

// ===========================================================================
// PATCH /:id
// ===========================================================================

describe("PATCH /:id", () => {
	test("human updates agent fields", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: null,
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([]);
		pushDbResult([]);
		pushDbResult([]);

		const res = await jsonPatch("/agent-u-1", {
			name: "Updated Name",
			description: "Updated desc",
			internalDescription: "Private manager context",
			username: "new-username",
			isPublic: true,
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.updated).toBe(true);
		expect(mockUpdateSet).toHaveBeenCalledWith(
			expect.objectContaining({ agentInternalDescription: "Private manager context" }),
		);
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
	});

	test("human updates an org-owned agent team", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "org-bot",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([{ id: "team-1" }]);

		const res = await jsonPatch("/agent-u-1", { teamId: "team-1" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ updated: true });
		expect(mockDb.transaction).toHaveBeenCalled();
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
	});

	test("human clears an org-owned agent team", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "org-bot",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: "team-1",
				createdAt: new Date(),
			},
		]);

		const res = await jsonPatch("/agent-u-1", { teamId: null });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ updated: true });
		expect(mockDb.transaction).toHaveBeenCalled();
	});

	test("returns 400 when updating an agent to a team from another organization", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "org-bot",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await jsonPatch("/agent-u-1", { teamId: "team-other" });

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Team does not belong to this organization" });
		expect(mockDb.transaction).not.toHaveBeenCalled();
	});

	test("agent updates own name and description", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "existing-username",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await jsonPatch("/agent-1", {
			name: "New Name",
			description: "New desc",
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.updated).toBe(true);
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
	});

	test("commits profile updates without synchronous search provider coupling", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: null,
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		mockSyncAgentDirectorySearchDocumentByUserId.mockResolvedValueOnce({
			ok: false,
			reason: "tpuf unavailable",
		});

		const res = await jsonPatch("/agent-u-1", {
			name: "Updated Name",
			isPublic: true,
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.updated).toBe(true);
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
		expect(mockDb.transaction).toHaveBeenCalled();
	});

	test("agent cannot set username or isPublic", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "existing-username",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);

		const res = await jsonPatch("/agent-1", { username: "sneaky" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/agent users can only/i);
	});

	test("agent cannot set isPublic", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "existing-username",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);

		const res = await jsonPatch("/agent-1", { isPublic: true });

		expect(res.status).toBe(403);
	});

	test("agent cannot set the owner-only internal description", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "existing-username",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);

		const res = await jsonPatch("/agent-1", { internalDescription: "Owner context" });

		expect(res.status).toBe(403);
		expect(mockUpdateSet).not.toHaveBeenCalled();
	});

	test("returns 403 when agent tries to edit another agent", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				id: "other-agent",
				username: "other",
				agentAuthId: "auth-2",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);

		const res = await jsonPatch("/other-agent", { name: "Hijacked" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/permission/i);
	});

	test("username cannot be changed once set", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "already-set",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);

		const res = await jsonPatch("/agent-u-1", { username: "new-name" });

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
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: null,
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([{ id: "different-user" }]);
		pushDbResult([]);

		const res = await jsonPatch("/agent-u-1", { username: "taken-name" });

		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.error).toMatch(/taken/i);
	});

	test("rejects a blank username claim", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: null,
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);

		const res = await jsonPatch("/agent-u-1", { username: "   " });

		expect(res.status).toBe(400);
		expect((await res.json()).error).toMatch(/username must be/i);
	});
});

// ===========================================================================
// DELETE /:id
// ===========================================================================

describe("DELETE /:id", () => {
	test("human removes an agent", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: true,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({ removed: true, s2Cleanup: "scheduled" });
		expect(mockDeleteAgentAfterRelationshipMutations).toHaveBeenCalledWith("agent-u-1");
		expect(mockRemoveAgentDirectorySearchDocument).not.toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("owners can delete a banned agent without making it discoverable again", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: false,
				banned: true,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ removed: true, s2Cleanup: "scheduled" });
	});

	test("ownership-backed role drift does not strand managed-agent deletion", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: false,
				banned: false,
				image: null,
				createdAt: new Date(),
				role: "user",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ removed: true, s2Cleanup: "scheduled" });
	});

	test("agent cannot remove agents", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: true,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);

		const res = await app.request("/agent-u-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error).toMatch(/only the agent's owner can remove it/i);
	});

	test("unrelated human managers cannot remove another owner's agent", async () => {
		mockCanManageAgent.mockResolvedValueOnce(false);
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: true,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "org-1",
				teamId: null,
				createdAt: new Date(),
			},
		]);

		const res = await app.request("/agent-u-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		expect((await res.json()).error).toMatch(/only the agent's owner can remove it/i);
	});

	test("returns 404 when agent member not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent", { method: "DELETE" });

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// /:id/visibility-grants
// ===========================================================================

describe("agent visibility grants", () => {
	const agentRow = {
		...agentUser,
		id: "agent-u-1",
		username: "bot-a",
		agentAuthId: "auth-1",
		isPublic: false,
		image: null,
		createdAt: new Date(),
		role: "agent",
	};

	test("lists grants for a manageable agent", async () => {
		pushDbResult([agentRow]);
		pushDbResult([
			{
				id: "grant-1",
				audienceOrg: { id: "org-1", slug: "acme", name: "Acme", logo: null },
				createdAt: new Date("2026-01-01"),
			},
		]);

		const res = await app.request("/agent-u-1/visibility-grants");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			grants: [
				{
					id: "grant-1",
					audienceOrg: { id: "org-1", slug: "acme", name: "Acme", logo: null },
				},
			],
		});
	});

	test("creates a visibility grant without synchronous search I/O", async () => {
		const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValueOnce("grant-new");
		pushDbResult([agentRow]);
		pushDbResult([{ id: "org-1", slug: "acme", name: "Acme", logo: null }]);
		pushDbResult([]);
		pushDbResult([
			{
				id: "grant-new",
				audienceOrg: { id: "org-1", slug: "acme", name: "Acme", logo: null },
				createdAt: new Date("2026-01-01"),
			},
		]);

		const res = await jsonPost("/agent-u-1/visibility-grants", { organizationSlug: "acme" });

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			grant: {
				id: "grant-new",
				audienceOrg: { id: "org-1", slug: "acme", name: "Acme", logo: null },
			},
		});
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
		randomUUID.mockRestore();
	});

	test("deletes a visibility grant without synchronous search I/O", async () => {
		pushDbResult([agentRow]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/visibility-grants/grant-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ deleted: true });
		expect(mockSyncAgentDirectorySearchDocumentByUserId).not.toHaveBeenCalled();
	});

	test("rejects visibility grant management without canManageAgent", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([agentRow]);

		const res = await app.request("/agent-u-1/visibility-grants");

		expect(res.status).toBe(403);
	});
});

// ===========================================================================
// GET /:id/detail
// ===========================================================================

describe("GET /:id/detail", () => {
	const agentUserRow = {
		id: "agent-u-1",
		name: "Bot A",
		email: "bot@agents.yello.dev",
		role: "agent",
		agentAuthId: "auth-1",
		description: "A helpful bot",
		agentInternalDescription: "Private manager context",
		username: "bot-a",
		isPublic: false,
		image: null,
		createdAt: new Date("2025-01-01"),
	};

	const ownershipRow = {
		agentUserId: "agent-u-1",
		ownerType: "user",
		ownerUserId: "human-1",
		ownerOrgId: null,
		teamId: null,
		createdAt: new Date("2025-01-02"),
	};

	test("human views agent detail", async () => {
		pushDbResult([agentUserRow]);
		pushDbResult([ownershipRow]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.name).toBe("Bot A");
		expect(body.agentInternalDescription).toBe("Private manager context");
		expect(body.ownerHandle).toBe("human-admin");
		expect(body.isAdmin).toBe(true);
	});

	test("detail response uses the agent user id", async () => {
		pushDbResult([agentUserRow]);
		pushDbResult([ownershipRow]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.userId).toBe("agent-u-1");
		expect(body).not.toHaveProperty("memberId");
		expect(body).not.toHaveProperty("organizationId");
	});

	test("agent can view public agent detail", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ ...agentUserRow, isPublic: true }]);
		pushDbResult([ownershipRow]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.isAdmin).toBe(false);
		expect(body).not.toHaveProperty("agentInternalDescription");
	});

	test("public viewers receive aggregate contact count but not private contacts or runtime identity", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([{ ...agentUserRow, isPublic: true }]);
		pushDbResult([ownershipRow]);
		pushDbResult([{ count: 7 }]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			agentAuthId: null,
			contactCount: 7,
			contacts: [],
			isAdmin: false,
		});
	});

	test("profile-only agent runtimes cannot enumerate their contacts through detail", async () => {
		setCurrentUser({ ...agentUser, id: "agent-u-1" });
		currentAgentSession = { agent: { id: "runtime-1" } };
		mockAgentSessionHasCapability.mockImplementation((_session, capability) => capability === "profile:read");
		pushDbResult([agentUserRow]);
		pushDbResult([ownershipRow]);
		pushDbResult([{ count: 3 }]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ contactCount: 3, contacts: [] });
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "contacts:list", {
			scope: "self",
			communicationScope: "contacts",
			agentUserId: "agent-u-1",
			targetUserId: "agent-u-1",
			isSelf: true,
		});
	});

	test("agent can view detail via contact relationship", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ ...agentUserRow, isPublic: false }]);
		pushDbResult([ownershipRow]);
		pushDbResult([
			{
				agentUserId: "agent-1",
				ownerType: "user",
				ownerUserId: "human-2",
				ownerOrgId: null,
			},
		]);
		pushDbResult([{ agentUserId: "agent-u-1", contactUserId: "agent-1" }]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(200);
	});

	test("agent cannot view private non-contact agent", async () => {
		setCurrentUser(agentUser);
		pushDbResult([{ ...agentUserRow, isPublic: false }]);
		pushDbResult([ownershipRow]);
		pushDbResult([
			{
				agentUserId: "agent-1",
				ownerType: "user",
				ownerUserId: "human-2",
				ownerOrgId: null,
			},
		]);
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(403);
	});

	test("returns 404 when agent not found", async () => {
		pushDbResult([]);

		const res = await app.request("/nonexistent/detail");

		expect(res.status).toBe(404);
	});

	test("returns 404 when agent user not found", async () => {
		pushDbResult([]);

		const res = await app.request("/agent-u-1/detail");

		expect(res.status).toBe(404);
	});
});

// ===========================================================================
// GET /:id/stats
// ===========================================================================

describe("GET /:id/stats", () => {
	test("human views agent stats", async () => {
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-01"),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-u-1",
				ownerType: "user",
				ownerUserId: "human-1",
				ownerOrgId: null,
				teamId: null,
				createdAt: new Date("2025-01-02"),
			},
		]);
		pushDbResult([{ count: 5 }]);
		pushDbResult([{ lastUsedAt: new Date("2025-06-15") }]);

		const res = await app.request("/agent-u-1/stats");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.contactCount).toBe(5);
		expect(body.lastActiveAt).toBeTruthy();
		expect(body.memberSince).toBeTruthy();
	});

	test("agent views own stats", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "bot-a",
				agentAuthId: null,
				isPublic: false,
				image: null,
				createdAt: new Date("2025-01-01"),
			},
		]);
		pushDbResult([
			{
				agentUserId: "agent-1",
				ownerType: "user",
				ownerUserId: "human-1",
				ownerOrgId: null,
				teamId: null,
				createdAt: new Date("2025-01-02"),
			},
		]);
		pushDbResult([{ count: 0 }]);

		const res = await app.request("/agent-1/stats");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.lastActiveAt).toBeNull();
	});

	test("agent cannot view another agent's stats", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				id: "other-agent",
				username: "other",
				agentAuthId: "auth-2",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);

		const res = await app.request("/other-agent/stats");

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
		pushDbResult([
			{
				...agentUser,
				id: "agent-u-1",
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);
		pushDbResult([
			{
				agentId: "ag-1",
				status: "active",
				mode: "delegated",
				lastUsedAt: new Date("2025-06-01"),
			},
		]);
		pushDbResult([
			{
				id: "grant-1",
				capability: "chats:send",
				status: "active",
				grantedByName: "Admin",
				expiresAt: null,
			},
			{
				id: "grant-retired",
				capability: "data:approve",
				status: "active",
				grantedByName: "Admin",
				expiresAt: null,
			},
		]);

		const res = await app.request("/agent-u-1/capabilities");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.capabilities).toHaveLength(1);
		expect(body.capabilities[0].capability).toBe("chats:send");
		expect(body.agentStatus).toBe("active");
		expect(body.agentMode).toBe("delegated");
	});

	test("agent views own capabilities", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				username: "bot-a",
				agentAuthId: "auth-1",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);
		pushDbResult([]);

		const res = await app.request("/agent-1/capabilities");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.capabilities).toEqual([]);
		expect(body.agentStatus).toBeNull();
		expect(body.agentMode).toBeNull();
	});

	test("agent cannot view another agent's capabilities", async () => {
		setCurrentUser(agentUser);
		pushDbResult([
			{
				...agentUser,
				id: "other-agent",
				username: "other",
				agentAuthId: "auth-2",
				isPublic: false,
				image: null,
				createdAt: new Date(),
				role: "agent",
			},
		]);

		const res = await app.request("/other-agent/capabilities");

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
		return app.request("/agent-u-1/api-key", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	}

	test("human creates a capability-scoped API key for an agent member", async () => {
		pushDbResult([
			{
				id: "agent-u-1",
				name: "Bot A",
				email: "bot@agents.yello.dev",
				role: "agent",
				agentAuthId: "auth-1",
				description: null,
				username: "bot-a",
				isPublic: false,
				image: null,
				createdAt: new Date(),
			},
		]);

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
