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
const mockGetRuntimeApproval = vi.hoisted(() => vi.fn());
const mockReadAuthJson = vi.hoisted(() => vi.fn());
const mockValidateCapabilityList = vi.hoisted(() => vi.fn());
const mockVerifyRuntimeUserCode = vi.hoisted(() => vi.fn());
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
	delete: (...args: unknown[]) => {
		dbOps.push({ method: "delete", args });
		return createChainableMock();
	},
	transaction: async (callback: (tx: typeof mockDb) => unknown) => {
		dbOps.push({ method: "transaction", args: [] });
		return callback(mockDb);
	},
};

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));

vi.mock("@server/features/agents/agent-runtimes", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/agents/agent-runtimes")>()),
	activeCapabilityNames: mockActiveCapabilityNames,
	callAuth: mockCallAuth,
	getPendingRuntime: mockGetPendingRuntime,
	getRuntimeApproval: mockGetRuntimeApproval,
	readAuthJson: mockReadAuthJson,
	validateCapabilityList: mockValidateCapabilityList,
	verifyRuntimeUserCode: mockVerifyRuntimeUserCode,
}));

vi.mock("@server/features/agents/agent-ownership", () => ({
	canManageAgent: mockCanManageAgent,
	getOwnerHandle: mockGetOwnerHandle,
	getUserScopes: mockGetUserScopes,
	listManagedAgentUserIds: mockListManagedAgentUserIds,
	resolveAgentOwner: mockResolveAgentOwner,
	resolveAgentOwnersMap: mockResolveAgentOwnersMap,
}));

vi.mock("@server/features/auth/auth", () => ({
	auth: { handler: vi.fn() },
	YELLO_AGENT_CAPABILITY_SET: new Set<string>(),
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

vi.mock("@server/infra/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => {
		if (!result.success) {
			return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
		}
	},
}));

vi.mock("@server/db/schema", () => {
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
			"approvalRequestId",
			"approvedByUserId",
			"status",
			"claimToken",
			"createdAt",
			"updatedAt",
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
	lt: (...args: unknown[]) => ({ _op: "lt", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
}));

const { default: agentRuntimesRouter } = await import("@server/api/agent-runtimes");
const app = new Hono().route("/", agentRuntimesRouter);

function pendingRuntime() {
	return {
		runtime: { authAgentId: "auth-agent-1", authHostId: "host-1", name: "Runtime" },
		approvalId: "approval-1",
		approvalStatus: "pending",
		approvalExpiresAt: new Date("2099-01-01T00:00:00.000Z"),
		userCodeHash: "stored-code-hash",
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
	mockGetRuntimeApproval.mockResolvedValue(pendingRuntime());
	mockValidateCapabilityList.mockReturnValue(null);
	mockVerifyRuntimeUserCode.mockResolvedValue(true);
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
	test("pending listing without agentUserId is rejected", async () => {
		const res = await app.request("/?status=pending");

		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.error).toContain("agentUserId is required");
	});

	test("pending lists manageable agents by user id with owner handles", async () => {
		pushDbResult([
			{ userId: "agent-1", name: "Agent One", username: "one" },
			{ userId: "agent-2", name: "Agent Two", username: "two" },
		]);

		const res = await app.request("/?status=pending&agentUserId=auth-agent-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toHaveLength(1);
		expect(body.data[0].manageableOrganizations).toBeUndefined();
		expect(body.data[0].creatableScopes).toEqual([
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
		expect(body.data[0].manageableAgents).toEqual([
			{ userId: "agent-1", name: "Agent One", username: "one", ownerHandle: "org-one" },
			{ userId: "agent-2", name: "Agent Two", username: "two", ownerHandle: "owner-two" },
		]);
	});

	test("pending supports creating the first personal agent", async () => {
		mockListManagedAgentUserIds.mockResolvedValue([]);
		mockGetUserScopes.mockResolvedValue([{ type: "personal" }]);
		pushDbResult([]);

		const res = await app.request("/?status=pending&agentUserId=auth-agent-1");

		expect(res.status).toBe(200);
		expect((await res.json()).data[0]).toMatchObject({
			manageableAgents: [],
			creatableScopes: [{ type: "personal" }],
		});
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

		const res = await app.request("/?status=pending&agentUserId=auth-agent-1");

		expect(res.status).toBe(200);
		expect((await res.json()).data[0].creatableScopes).toEqual([{ type: "personal" }]);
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
		const intent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "pending",
			updatedAt: new Date(),
		};
		pushDbResult(
			[],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[intent],
			[{ ...intent, status: "approving", claimToken: "claim-1" }],
			[{ id: "link-1" }],
			[],
			[],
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

	test("approve reconciles an expired claim after Better Auth already committed", async () => {
		const staleIntent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "approving",
			updatedAt: new Date(0),
		};
		mockGetRuntimeApproval.mockResolvedValue({
			...pendingRuntime(),
			approvalStatus: "approved",
			capabilities: [{ capability: "profile:read", status: "active" }],
		});
		pushDbResult(
			[staleIntent],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[{ ...staleIntent, status: "approving", claimToken: "claim-2", updatedAt: new Date() }],
			[{ id: "link-1" }],
			[],
			[],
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
		expect(await res.json()).toMatchObject({ runtimeLinkId: "link-1", recovered: true });
		expect(mockCallAuth).not.toHaveBeenCalled();
	});

	test("approve is idempotent after the runtime link is active", async () => {
		const activeLink = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "active",
			updatedAt: new Date(),
		};
		pushDbResult([activeLink], [{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }]);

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
		expect(await res.json()).toEqual({ status: "approved", runtimeLinkId: "link-1", recovered: true });
		expect(mockCallAuth).not.toHaveBeenCalled();
	});

	test("approve rejects a concurrent request while the claim lease is held", async () => {
		const activeClaim = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "approving",
			updatedAt: new Date(),
		};
		pushDbResult([activeClaim], [{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }], []);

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

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "Runtime approval is already in progress", retryable: true });
		expect(mockCallAuth).not.toHaveBeenCalled();
	});

	test("approve preserves a retryable intent after an uncertain dependency failure", async () => {
		const intent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "pending",
			updatedAt: new Date(),
		};
		mockCallAuth.mockResolvedValue(new Response(JSON.stringify({ error: "database_unavailable" }), { status: 500 }));
		pushDbResult(
			[],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[intent],
			[{ ...intent, status: "approving", claimToken: "claim-1" }],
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

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "database_unavailable", retryable: true });
		expect(dbOps.some((op) => op.method === "delete")).toBe(false);
	});

	test("a stale successful claimant cannot overwrite a newer active link", async () => {
		const intent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "pending",
			updatedAt: new Date(),
		};
		const activeLink = { ...intent, status: "active", claimToken: null };
		pushDbResult(
			[],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[intent],
			[{ ...intent, status: "approving", claimToken: "stale-claim" }],
			[],
			[activeLink],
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
		expect(await res.json()).toEqual({ status: "approved", runtimeLinkId: "link-1", recovered: true });
		const agentUpdates = dbOps.filter(
			(op) => op.method === "update" && (op.args[0] as { _name?: string } | undefined)?._name === "agent",
		);
		expect(agentUpdates).toHaveLength(0);
	});

	test("a stale rejected claimant cannot release a newer claim", async () => {
		const intent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "pending",
			updatedAt: new Date(),
		};
		mockCallAuth.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_code" }), { status: 403 }));
		pushDbResult(
			[],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[intent],
			[{ ...intent, status: "approving", claimToken: "stale-claim" }],
			[],
		);

		const res = await app.request("/approve", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "WRONG-CODE",
				yelloAgentUserId: "agent-1",
				capabilities: ["profile:read"],
			}),
		});

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "Runtime approval claim was superseded", retryable: true });
	});

	test("a superseding claimant error preserves recovery after the stale claimant succeeds", async () => {
		const intent = {
			id: "link-1",
			yelloAgentUserId: "agent-1",
			authAgentId: "auth-agent-1",
			authHostId: "host-1",
			approvalRequestId: "approval-1",
			approvedByUserId: "human-1",
			status: "pending",
			updatedAt: new Date(),
		};
		const approved = {
			...pendingRuntime(),
			approvalStatus: "approved",
			capabilities: [{ capability: "profile:read", status: "active" }],
		};
		mockCallAuth.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_code" }), { status: 403 }));
		mockGetRuntimeApproval
			.mockResolvedValueOnce(pendingRuntime())
			.mockResolvedValueOnce(pendingRuntime())
			.mockResolvedValueOnce(approved);
		pushDbResult(
			[intent],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[{ ...intent, status: "approving", claimToken: "claim-2" }],
			[{ id: "link-1" }],
			[intent],
			[{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }],
			[{ ...intent, status: "approving", claimToken: "claim-3" }],
			[{ id: "link-1" }],
			[],
			[],
		);

		const request = () =>
			app.request("/approve", {
				method: "POST",
				headers: new Headers({ "Content-Type": "application/json" }),
				body: JSON.stringify({
					authAgentId: "auth-agent-1",
					userCode: "ABCD-EFGH",
					yelloAgentUserId: "agent-1",
					capabilities: ["profile:read"],
				}),
			});

		const supersedingResponse = await request();
		expect(supersedingResponse.status).toBe(403);
		expect(await supersedingResponse.json()).toEqual({ error: "invalid_code", retryable: true });
		expect(dbOps.some((op) => op.method === "delete")).toBe(false);

		// The older in-flight call commits in Better Auth after its local claim was superseded.
		const recoveryResponse = await request();
		expect(recoveryResponse.status).toBe(200);
		expect(await recoveryResponse.json()).toMatchObject({ runtimeLinkId: "link-1", recovered: true });
		expect(mockCallAuth).toHaveBeenCalledTimes(1);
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
		const [, init] = mockCallAuth.mock.calls[0] as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toMatchObject({
			approval_id: "approval-1",
			user_code: "ABCD-EFGH",
			action: "deny",
		});
	});

	test("deny rejects a user code that does not match the pending request", async () => {
		mockVerifyRuntimeUserCode.mockResolvedValue(false);
		pushDbResult([{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }]);

		const res = await app.request("/deny", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "WRONG-CODE",
				yelloAgentUserId: "agent-1",
			}),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Invalid user code" });
		expect(mockCallAuth).not.toHaveBeenCalled();
	});

	test("deny turns a nominally successful dependency error into a failed request", async () => {
		mockCallAuth.mockResolvedValue(new Response(JSON.stringify({ error: "dependency_error" }), { status: 200 }));
		pushDbResult([{ userId: "agent-1", name: "Agent One", username: "one", role: "agent" }]);

		const res = await app.request("/deny", {
			method: "POST",
			headers: new Headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				authAgentId: "auth-agent-1",
				userCode: "ABCD-EFGH",
				yelloAgentUserId: "agent-1",
			}),
		});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "dependency_error" });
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

		const res = await app.request("/?agentUserId=agent-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [] });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("delete rejects agent sessions before lookup, even with profile:update", async () => {
		currentUser = { id: "agent-user", name: "Agent", email: "agent@example.com", role: "agent" };
		currentAgentSession = { agent: { id: "auth-agent-1" } };
		mockAgentSessionHasCapability.mockReturnValue(true);
		mockCanManageAgent.mockResolvedValue(true);

		const res = await app.request("/link-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Runtime revocation requires a human manager session" });
		expect(mockCanManageAgent).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
	});

	test("delete rejects a human who does not manage the linked agent", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([
			{
				id: "link-1",
				yelloAgentUserId: "agent-1",
				authAgentId: "auth-agent-1",
				status: "active",
			},
		]);

		const res = await app.request("/link-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Only the agent's owner can revoke this runtime" });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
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
