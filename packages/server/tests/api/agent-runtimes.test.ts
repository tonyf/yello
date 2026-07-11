import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string; role?: string } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
let currentAgentSession: { agent: { id: string } } | null = null;
const currentSession = { id: "session-1", userId: "human-1" };

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;
let dbOps: { method: string; args: unknown[] }[] = [];

const mockActiveCapabilityNames = vi.hoisted(() => vi.fn());
const mockCallAuth = vi.hoisted(() => vi.fn());
const mockGetPendingRuntime = vi.hoisted(() => vi.fn());
const mockReadAuthJson = vi.hoisted(() => vi.fn());
const mockValidateCapabilityList = vi.hoisted(() => vi.fn());
const mockAgentSessionHasCapability = vi.hoisted(() => vi.fn());
const mockCanManageAgent = vi.hoisted(() => vi.fn());
const mockGetOwnerHandle = vi.hoisted(() => vi.fn());
const mockGetUserScopes = vi.hoisted(() => vi.fn());
const mockListManagedAgentUserIds = vi.hoisted(() => vi.fn());
const mockResolveAgentOwner = vi.hoisted(() => vi.fn());
const mockResolveAgentOwnersMap = vi.hoisted(() => vi.fn());

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function resetDb() {
	dbResults = [];
	dbResultIndex = 0;
	dbOps = [];
}

function nextDbResult() {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return (...args: unknown[]) => {
				dbOps.push({ method: String(prop), args });
				return proxy;
			};
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy as Record<string, (...args: unknown[]) => unknown>;
}

const mockDb = {
	select: (...args: unknown[]) => {
		dbOps.push({ method: "select", args });
		return createChainableMock();
	},
	insert: (...args: unknown[]) => {
		dbOps.push({ method: "insert", args });
		return createChainableMock();
	},
	update: (...args: unknown[]) => {
		dbOps.push({ method: "update", args });
		return createChainableMock();
	},
	transaction: async (callback: (tx: typeof mockDb) => unknown) => {
		dbOps.push({ method: "transaction", args: [] });
		return callback(mockDb);
	},
};

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));

vi.mock("@/lib/agent-runtimes", () => ({
	activeCapabilityNames: mockActiveCapabilityNames,
	callAuth: mockCallAuth,
	getPendingRuntime: mockGetPendingRuntime,
	readAuthJson: mockReadAuthJson,
	validateCapabilityList: mockValidateCapabilityList,
}));

vi.mock("@/lib/agent-ownership", () => ({
	canManageAgent: mockCanManageAgent,
	getOwnerHandle: mockGetOwnerHandle,
	getUserScopes: mockGetUserScopes,
	listManagedAgentUserIds: mockListManagedAgentUserIds,
	resolveAgentOwner: mockResolveAgentOwner,
	resolveAgentOwnersMap: mockResolveAgentOwnersMap,
}));

vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: mockAgentSessionHasCapability,
	requireAuth: vi.fn(
		async (
			c: {
				set: (key: string, value: unknown) => void;
			},
			next: () => Promise<void>,
		) => {
			c.set("user", currentUser);
			c.set("session", currentSession);
			c.set("agentSession", currentAgentSession);
			await next();
		},
	),
}));

vi.mock("@/lib/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => {
		if (!result.success) {
			return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
		}
	},
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		user: makeTable("user", ["id", "name", "username", "role"]),
		agentRuntimeLink: makeTable("agentRuntimeLink", [
			"id",
			"yelloAgentUserId",
			"authAgentId",
			"authHostId",
			"approvedByUserId",
			"status",
			"createdAt",
			"revokedAt",
		]),
		agentCapabilityGrant: makeTable("agentCapabilityGrant", [
			"agentId",
			"capability",
			"status",
			"expiresAt",
			"grantedBy",
			"deniedBy",
			"updatedAt",
		]),
		approvalRequest: makeTable("approvalRequest", ["id", "status", "userId", "updatedAt"]),
		agent: makeTable("agent", [
			"id",
			"name",
			"status",
			"mode",
			"hostId",
			"userId",
			"activatedAt",
			"updatedAt",
			"publicKey",
			"kid",
			"lastUsedAt",
		]),
		agentHost: makeTable("agentHost", ["id", "name"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
}));

const { default: agentRuntimesRouter } = await import("@/api/agent-runtimes");
const app = new Hono().route("/", agentRuntimesRouter);

function pendingRuntime() {
	return {
		runtime: { authAgentId: "auth-agent-1", authHostId: "host-1", name: "Runtime" },
		approvalId: "approval-1",
		capabilities: [],
		requestedCapabilities: new Set(["profile:read"]),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	resetDb();
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	currentAgentSession = null;
	mockActiveCapabilityNames.mockReturnValue(["profile:read"]);
	mockCallAuth.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
	mockReadAuthJson.mockImplementation(async (res: Response) => res.json());
	mockGetPendingRuntime.mockResolvedValue(pendingRuntime());
	mockValidateCapabilityList.mockReturnValue(null);
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCanManageAgent.mockResolvedValue(true);
	mockGetOwnerHandle.mockImplementation(
		(owner: { type: "user" | "organization"; username?: string; slug?: string }) =>
			owner.type === "user" ? (owner.username ?? null) : owner.slug,
	);
	mockListManagedAgentUserIds.mockResolvedValue(["agent-1", "agent-2"]);
	mockGetUserScopes.mockResolvedValue([
		{ type: "personal" },
		{
			type: "organization",
			id: "org-1",
			name: "Acme",
			slug: "acme",
			logo: null,
			role: "owner",
			canManage: true,
			teams: [],
		},
	]);
	mockResolveAgentOwner.mockResolvedValue({
		type: "organization",
		organizationId: "org-1",
		name: "Org One",
		slug: "org-one",
		logo: null,
	});
	mockResolveAgentOwnersMap.mockResolvedValue({
		"agent-1": { type: "organization", organizationId: "org-1", name: "Org One", slug: "org-one", logo: null },
		"agent-2": { type: "user", userId: "owner-2", name: "Owner Two", username: "owner-two", image: null },
	});
});

describe("agent runtimes API", () => {
	test("pending lists manageable agents by user id with owner handles", async () => {
		pushDbResult([
			{ userId: "agent-1", name: "Agent One", username: "one" },
			{ userId: "agent-2", name: "Agent Two", username: "two" },
		]);

		const res = await app.request("/pending?authAgentId=auth-agent-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.manageableOrganizations).toBeUndefined();
		expect(body.creatableScopes).toEqual([
			{ type: "personal" },
			{
				type: "organization",
				id: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
				role: "owner",
				canManage: true,
				teams: [],
			},
		]);
		expect(body.manageableAgents).toEqual([
			{ userId: "agent-1", name: "Agent One", username: "one", ownerHandle: "org-one" },
			{ userId: "agent-2", name: "Agent Two", username: "two", ownerHandle: "owner-two" },
		]);
	});

	test("pending supports creating the first personal agent", async () => {
		mockListManagedAgentUserIds.mockResolvedValue([]);
		mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);
		pushDbResult([]);

		const res = await app.request("/pending?authAgentId=auth-agent-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ manageableAgents: [], creatableScopes: [{ type: "personal" }] });
	});

	test("pending excludes organization scopes the user cannot manage", async () => {
		mockGetUserScopes.mockResolvedValue([
			{ type: "personal" },
			{
				type: "organization",
				id: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
				role: "member",
				canManage: false,
				teams: [],
			},
		]);
		pushDbResult([]);

		const res = await app.request("/pending?authAgentId=auth-agent-1");

		expect(res.status).toBe(200);
		expect((await res.json()).creatableScopes).toEqual([{ type: "personal" }]);
	});

	test("current returns owner shape instead of organization", async () => {
		currentAgentSession = { agent: { id: "auth-agent-1" } };
		pushDbResult(
			[
				{
					runtimeLinkId: "link-1",
					authAgentId: "auth-agent-1",
					authHostId: "host-1",
					yelloAgentUserId: "agent-1",
				},
			],
			[
				{ capability: "profile:read", expiresAt: null },
				{ capability: "data:approve", expiresAt: null },
			],
		);

		const res = await app.request("/current");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.organization).toBeUndefined();
		expect(body.yelloAgentMemberId).toBeUndefined();
		expect(body.owner).toEqual({
			type: "organization",
			organizationId: "org-1",
			name: "Org One",
			slug: "org-one",
			logo: null,
		});
		expect(body.ownerHandle).toBe("org-one");
		expect(body.grantedCapabilities).toEqual(["profile:read"]);
	});

	test("approve uses canManageAgent and inserts runtime links without organizationId", async () => {
		pushDbResult(
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[],
			[],
			[],
			[],
			[{ id: "link-1" }],
		);

		const res = await app.request("/approve", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-EFGH",
				yelloAgentUserId: "agent-1",
				capabilities: ["profile:read"],
			}),
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, runtimeLinkId: "link-1" });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		const linkInsert = dbOps.find((op) => {
			const row = op.args[0] as { yelloAgentUserId?: string };
			return op.method === "values" && row?.yelloAgentUserId === "agent-1";
		});
		expect(linkInsert?.args[0]).not.toHaveProperty("organizationId");
	});

	test("approve marks pre-approval failures as safe for new-agent rollback", async () => {
		mockGetPendingRuntime.mockResolvedValue(null);

		const res = await app.request("/approve", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "expired-runtime",
				userCode: "ABCD-EFGH",
				yelloAgentUserId: "new-agent",
				capabilities: ["profile:read"],
			}),
		});

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			error: "Pending runtime request not found",
			canRollbackNewAgent: true,
		});
	});

	test("deny uses canManageAgent on the target agent", async () => {
		pushDbResult([{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }]);

		const res = await app.request("/deny", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-EFGH",
				yelloAgentUserId: "agent-1",
				reason: "no",
			}),
		});

		expect(res.status).toBe(200);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("first-time users can deny a pending runtime without creating an agent", async () => {
		mockListManagedAgentUserIds.mockResolvedValue([]);
		mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);

		const res = await app.request("/deny", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-EFGH",
				reason: "no",
			}),
		});

		expect(res.status).toBe(200);
		expect(mockCallAuth).toHaveBeenCalled();
	});

	test("agent identities cannot use the first-agent denial path", async () => {
		currentUser = { id: "agent-user", name: "Agent", email: "agent@example.com", role: "agent" };
		mockListManagedAgentUserIds.mockResolvedValue([]);
		mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);

		const res = await app.request("/deny", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-EFGH",
				reason: "no",
			}),
		});

		expect(res.status).toBe(403);
		expect(mockCallAuth).not.toHaveBeenCalled();
	});

	test("by-agent path is keyed by agent user id", async () => {
		pushDbResult([{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }], []);

		const res = await app.request("/by-agent/agent-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("delete uses canManageAgent on the linked agent", async () => {
		pushDbResult(
			[
				{
					id: "link-1",
					yelloAgentUserId: "agent-1",
					authAgentId: "auth-agent-1",
					status: "active",
				},
			],
			[],
			[],
			[],
		);

		const res = await app.request("/link-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ revoked: true });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(dbOps.some((op) => op.method === "transaction")).toBe(true);
	});
});
