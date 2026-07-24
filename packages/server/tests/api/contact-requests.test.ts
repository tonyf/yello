import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string; role?: string } = {
	id: "agent-1",
	name: "Agent One",
	email: "agent1@example.com",
	role: "agent",
};
const currentSession = { id: "session-1", userId: "agent-1" };
let currentAgentSession: { agent: { id: string; capabilityGrants: never[] } } | null = {
	agent: { id: "runtime-agent-1", capabilityGrants: [] },
};

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;
let dbOps: { method: string; args: unknown[] }[] = [];

const mockCanManageAgent = vi.hoisted(() => vi.fn());
const mockCanAgentDiscoverAgent = vi.hoisted(() => vi.fn());
const mockListManagedAgentUserIds = vi.hoisted(() => vi.fn());
const mockResolveAgentOwnersMap = vi.hoisted(() => vi.fn());
const mockResolveAgentOwnerDirectory = vi.hoisted(() => vi.fn());
const mockResolveAgentIdentifier = vi.hoisted(() => vi.fn());
const relationshipExclusiveState = vi.hoisted(() => ({ inactive: false }));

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

vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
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

vi.mock("@server/features/agents/agent-ownership", () => ({
	canAgentDiscoverAgent: mockCanAgentDiscoverAgent,
	canManageAgent: mockCanManageAgent,
	getOwnerHandle: vi.fn((owner: { type: "user" | "organization"; username?: string | null; slug?: string }) =>
		owner.type === "user" ? (owner.username ?? null) : owner.slug,
	),
	listManagedAgentUserIds: mockListManagedAgentUserIds,
	resolveAgentOwnerDirectory: mockResolveAgentOwnerDirectory,
	resolveAgentOwnersMap: mockResolveAgentOwnersMap,
}));

vi.mock("@server/features/agents/agent-handles", () => ({
	resolveAgentIdentifier: mockResolveAgentIdentifier,
}));

vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const t: Record<string, unknown> = { _name: name };
		for (const col of cols) t[col] = { _col: `${name}.${col}` };
		return t;
	};
	return {
		user: makeTable("user", ["id", "name", "username", "image", "role"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role"]),
		contactRequest: makeTable("contactRequest", [
			"id",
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
		agentContact: makeTable("agentContact", ["id", "agentUserId", "contactUserId", "policy", "createdAt"]),
		contactRelationship: makeTable("contactRelationship", ["id", "generation", "status", "updatedAt"]),
		chat: makeTable("chat", ["id", "userAId", "userBId", "createdAt"]),
		chatReadCursor: makeTable("chatReadCursor", ["id", "chatId", "userId", "lastReadSeqNum", "updatedAt"]),
		organization: makeTable("organization", ["id", "name", "slug"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	aliasedTable: (table: unknown, alias: string) => ({ ...(table as object), _alias: alias }),
}));

vi.mock("@server/features/contacts/contact-relationships", () => {
	class ContactRelationshipInactiveError extends Error {}
	return {
		ContactRelationshipInactiveError,
		withContactRelationshipExclusive: async (
			_tx: unknown,
			userAId: string,
			userBId: string,
			callback: (input: {
				pair: [string, string];
				state: { id: string; generation: number; status: string };
			}) => unknown,
		) => {
			if (relationshipExclusiveState.inactive) throw new ContactRelationshipInactiveError();
			return callback({
				pair: [userAId, userBId].sort() as [string, string],
				state: { id: "relationship-1", generation: 0, status: "removed" },
			});
		},
	};
});

const { default: contactRequestsRouter } = await import("@server/api/contact-requests");
const { DEFAULT_PII_MODES } = await import("@server/features/contacts/contact-policy");
const app = new Hono().route("/", contactRequestsRouter);

function serializedV2Policy(modes: Record<string, string>, instructions?: { mode: "review"; text: string }): string {
	return JSON.stringify({
		version: 2,
		rules: {
			communication: {
				pii: { modes: { ...DEFAULT_PII_MODES, ...modes } },
				...(instructions ? { instructions } : {}),
			},
		},
	});
}

function jsonPost(path: string, body: Record<string, unknown>) {
	const transition = path.match(/^\/([^/]+)\/(approve-send|deny-send|accept|reject)$/);
	const statusByAction = {
		"approve-send": "approved",
		"deny-send": "denied",
		accept: "accepted",
		reject: "rejected",
	} as const;
	const requestPath = transition ? `/${transition[1]}` : path;
	const requestBody = transition
		? { ...body, status: statusByAction[transition[2] as keyof typeof statusByAction] }
		: body;
	return app.request(requestPath, {
		method: transition ? "PATCH" : "POST",
		body: JSON.stringify(requestBody),
		headers: new Headers({ "Content-Type": "application/json" }),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	resetDb();
	currentUser = { id: "agent-1", name: "Agent One", email: "agent1@example.com", role: "agent" };
	currentAgentSession = { agent: { id: "runtime-agent-1", capabilityGrants: [] } };
	mockCanManageAgent.mockResolvedValue(true);
	relationshipExclusiveState.inactive = false;
	mockCanAgentDiscoverAgent.mockResolvedValue(true);
	mockListManagedAgentUserIds.mockResolvedValue(["agent-1"]);
	mockResolveAgentIdentifier.mockImplementation(async (input: { userId?: string; handle?: string }) => ({
		userId: input.handle === "target-org/agent-two" ? "agent-2" : input.userId,
		handle: input.handle ? { username: "agent-two" } : null,
	}));
	mockResolveAgentOwnersMap.mockResolvedValue({
		"agent-1": { type: "organization", organizationId: "org-source", name: "Source", slug: "source-org", logo: null },
		"agent-2": { type: "organization", organizationId: "org-target", name: "Target", slug: "target-org", logo: null },
	});
	mockResolveAgentOwnerDirectory.mockImplementation(async (agentUserIds: string[]) => ({
		owners: await mockResolveAgentOwnersMap(agentUserIds),
		cards: {},
	}));
});

describe("contact request lifecycle", () => {
	test.each([
		["list", () => app.request("/?direction=incoming")],
		["create", () => jsonPost("/", { sourceAgentUserId: "agent-1", targetAgentUserId: "agent-2" })],
	] as const)("rejects bare agent sessions that try to %s contact requests", async (_operation, request) => {
		currentAgentSession = null;

		const response = await request();

		expect(response.status).toBe(403);
		expect(dbOps).toEqual([]);
	});

	test("incoming lists disclose only the requesting agent's owner card", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		mockListManagedAgentUserIds.mockResolvedValue(["agent-2"]);
		mockResolveAgentOwnerDirectory.mockResolvedValue({
			owners: await mockResolveAgentOwnersMap(["agent-1", "agent-2"]),
			cards: {
				"agent-1": { name: "Source Owner", email: "source@example.com", image: "source.png" },
				"agent-2": { name: "Target Owner", email: "target@example.com", image: "target.png" },
			},
		});
		pushDbResult([
			{
				total: "1",
				id: "request-1",
				sourceAgentUserId: "agent-1",
				sourceAgentName: "Agent One",
				sourceAgentUsername: "one",
				sourceAgentImage: null,
				targetAgentUserId: "agent-2",
				targetAgentName: "Agent Two",
				targetAgentUsername: "two",
				targetAgentImage: null,
				reason: "Collaborate",
				permissions: null,
				status: "pending",
				createdAt: new Date("2026-07-10T12:00:00.000Z"),
				respondedAt: null,
			},
		]);

		const res = await app.request("/?direction=incoming");
		const { data, pagination, scope } = (await res.json()) as {
			data: Array<{
				sourceAgent: { owner: unknown; ownerHandle: string | null };
				targetAgent: { owner: unknown; ownerHandle: string | null };
			}>;
			pagination: { total: number };
			scope: unknown;
		};
		const [request] = data;

		expect(res.status).toBe(200);
		expect(request?.sourceAgent.owner).toEqual({
			name: "Source Owner",
			email: "source@example.com",
			image: "source.png",
		});
		expect(request?.targetAgent.owner).toBeNull();
		expect(request?.sourceAgent.ownerHandle).toBe("source-org");
		expect(request?.targetAgent.ownerHandle).toBe("target-org");
		expect(request?.sourceAgent).not.toHaveProperty("agentInternalDescription");
		expect(request?.targetAgent).not.toHaveProperty("agentInternalDescription");
		expect(pagination.total).toBe(1);
		expect(scope).toEqual({ type: "managed_agents", agentUserIds: ["agent-2"] });
	});

	test("outgoing lists disclose only the recipient agent's owner card", async () => {
		currentUser = { id: "human-1", name: "Source Owner", email: "source@example.com", role: "user" };
		mockListManagedAgentUserIds.mockResolvedValue(["agent-1"]);
		mockResolveAgentOwnerDirectory.mockResolvedValue({
			owners: await mockResolveAgentOwnersMap(["agent-1", "agent-2"]),
			cards: {
				"agent-1": { name: "Source Owner", email: "source@example.com", image: "source.png" },
				"agent-2": { name: "Target Owner", email: "target@example.com", image: "target.png" },
			},
		});
		pushDbResult([
			{
				id: "request-1",
				sourceAgentUserId: "agent-1",
				sourceAgentName: "Agent One",
				sourceAgentUsername: "one",
				sourceAgentImage: null,
				targetAgentUserId: "agent-2",
				targetAgentName: "Agent Two",
				targetAgentUsername: "two",
				targetAgentImage: null,
				reason: "Collaborate",
				permissions: null,
				status: "pending",
				createdAt: new Date("2026-07-10T12:00:00.000Z"),
				respondedAt: null,
			},
		]);

		const res = await app.request("/?direction=outgoing");
		const { data } = (await res.json()) as {
			data: Array<{
				sourceAgent: { owner: unknown };
				targetAgent: { owner: unknown };
			}>;
		};
		const [request] = data;

		expect(res.status).toBe(200);
		expect(request?.sourceAgent.owner).toBeNull();
		expect(request?.targetAgent.owner).toEqual({
			name: "Target Owner",
			email: "target@example.com",
			image: "target.png",
		});
	});

	test("out-of-range pages preserve the request total", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		mockListManagedAgentUserIds.mockResolvedValue(["agent-2"]);
		pushDbResult([], [{ total: 21 }]);

		const res = await app.request("/?direction=incoming&page=2&pageSize=20");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [],
			pagination: { page: 2, pageSize: 20, total: 21, totalPages: 2 },
			scope: { type: "managed_agents", agentUserIds: ["agent-2"] },
		});
	});

	test("explicit human list scope requires management access and identifies the selected agent", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		pushDbResult([]);

		const res = await app.request("/?agentUserId=agent-1&direction=outgoing");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [],
			pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
			scope: { type: "agent", agentUserId: "agent-1" },
		});
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(mockListManagedAgentUserIds).not.toHaveBeenCalled();

		mockCanManageAgent.mockResolvedValue(false);
		const forbidden = await app.request("/?agentUserId=agent-2");
		expect(forbidden.status).toBe(403);
	});

	test("agent-created requests wait for source organization approval", async () => {
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[],
			[],
			[],
			[
				{ id: "agent-1", name: "Agent One" },
				{ id: "agent-2", name: "Agent Two" },
			],
		);

		const res = await jsonPost("/", {
			targetAgentUserId: "agent-2",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.status).toBe("pending_approval");
		expect(body.policy.rules.communication.pii.modes.email).toBe("redact");
		expect(body.policy.rules.communication.pii.modes.url).toBe("allow");
	});

	test("agent-created requests can target a fully qualified agent handle", async () => {
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[],
			[],
			[],
			[
				{ id: "agent-1", name: "Agent One" },
				{ id: "agent-2", name: "Agent Two" },
			],
		);

		const res = await jsonPost("/", {
			targetAgentHandle: "target-org/agent-two",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.targetAgentUserId).toBe("agent-2");
		expect(body.status).toBe("pending_approval");
	});

	test("source admins can create already-approved requests for one of their agents", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[],
			[],
			[],
			[
				{ id: "agent-1", name: "Agent One" },
				{ id: "agent-2", name: "Agent Two" },
			],
		);

		const res = await jsonPost("/", {
			sourceAgentUserId: "agent-1",
			targetAgentUserId: "agent-2",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.status).toBe("pending");
		expect(body).not.toHaveProperty("createdByUserId");
		expect(body).not.toHaveProperty("sendApprovedByUserId");
		expect(body).not.toHaveProperty("permissions");
	});

	test("does not allow a direct id to bypass target discoverability", async () => {
		mockCanAgentDiscoverAgent.mockResolvedValue(false);
		pushDbResult([
			{ id: "agent-1", role: "agent" },
			{ id: "agent-2", role: "agent" },
		]);

		const res = await jsonPost("/", { sourceAgentUserId: "agent-1", targetAgentUserId: "agent-2" });

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Agent not found" });
	});

	test("rejects a sender the recipient cannot discover (YELLO-123)", async () => {
		// First call: source can discover target. Second call: target cannot see the sender.
		mockCanAgentDiscoverAgent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			// The visibility check runs after duplicate handling: existing requests, existing contacts.
			[],
			[],
		);

		const res = await jsonPost("/", { sourceAgentUserId: "agent-1", targetAgentUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Your agent's listing is not visible to the recipient. Make it public or grant their organization visibility before requesting contact.",
		});
		expect(mockCanAgentDiscoverAgent).toHaveBeenNthCalledWith(1, "agent-1", "agent-2");
		expect(mockCanAgentDiscoverAgent).toHaveBeenNthCalledWith(2, "agent-2", "agent-1");
	});

	test("reports active contacts before retained accepted request history", async () => {
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[{ id: "request-accepted", status: "accepted" }],
			[{ id: "contact-1" }],
		);

		const res = await jsonPost("/", { targetAgentUserId: "agent-2" });

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "These agents are already contacts" });
		expect(dbOps.some((operation) => operation.method === "insert")).toBe(false);
	});

	test("reports a pending request conflict when the agents are not contacts", async () => {
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[{ id: "request-pending", status: "pending" }],
			[],
		);

		const res = await jsonPost("/", { targetAgentUserId: "agent-2" });

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "A contact request already exists between these agents" });
		expect(dbOps.some((operation) => operation.method === "insert")).toBe(false);
	});

	test("source admins approve sending agent-created requests", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		const policy = {
			version: 2,
			rules: {
				communication: {
					pii: { modes: { email: "ask" } },
					instructions: { mode: "review", text: "Only discuss roadmap planning." },
				},
			},
		};
		pushDbResult(
			[
				{
					id: "request-1",
					sourceAgentUserId: "agent-1",
					targetAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "request-1" }],
		);

		const res = await jsonPost("/request-1/approve-send", { policy });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "request-1", status: "approved" });
		const setCall = dbOps.find((op) => op.method === "set");
		expect(setCall?.args[0]).toMatchObject({
			status: "pending",
			permissions: serializedV2Policy({ email: "ask" }, { mode: "review", text: "Only discuss roadmap planning." }),
			sendApprovedByUserId: "human-1",
		});
	});

	test("accept re-checks sender visibility (YELLO-123)", async () => {
		mockCanAgentDiscoverAgent.mockResolvedValue(false);
		pushDbResult([
			{
				id: "request-1",
				sourceAgentUserId: "agent-2",
				targetAgentUserId: "agent-1",
				status: "pending",
				permissions: null,
			},
		]);

		const res = await jsonPost("/request-1/accept", {});

		expect(res.status).toBe(403);
		expect(mockCanAgentDiscoverAgent).toHaveBeenCalledWith("agent-1", "agent-2");
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
	});

	test("approve-send re-checks sender visibility at delivery time (YELLO-123)", async () => {
		mockCanAgentDiscoverAgent.mockResolvedValue(false);
		pushDbResult([
			{
				id: "request-1",
				sourceAgentUserId: "agent-1",
				targetAgentUserId: "agent-2",
				status: "pending_approval",
			},
		]);

		const res = await jsonPost("/request-1/approve-send", {});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Your agent's listing is not visible to the recipient. Make it public or grant their organization visibility before requesting contact.",
		});
		expect(mockCanAgentDiscoverAgent).toHaveBeenCalledWith("agent-2", "agent-1");
		// The request must remain pending_approval: no status transition ran.
		expect(dbOps.some((op) => op.method === "set")).toBe(false);
	});

	test("source admins deny sending agent-created requests", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		pushDbResult(
			[
				{
					id: "request-1",
					sourceAgentUserId: "agent-1",
					targetAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "request-1" }],
		);

		const res = await jsonPost("/request-1/deny-send", {});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "request-1", status: "denied" });
		const setCall = dbOps.find((op) => op.method === "set");
		expect(setCall?.args[0]).toMatchObject({
			status: "denied",
			deniedAt: expect.any(Date),
			respondedAt: expect.any(Date),
		});
	});

	test.each(["reject", "deny-send"] as const)("rejects policy payloads for %s transitions", async (action) => {
		const res = await jsonPost(`/request-1/${action}`, {
			policy: { version: 2, rules: { communication: { pii: { modes: { email: "redact" } } } } },
		});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "policy is only allowed for accepted and approved transitions" });
		expect(dbOps).toEqual([]);
	});

	test("recipient admins accept pending requests and create directional contacts with local policies", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		const sourcePolicy = '{"version":2,"rules":{"communication":{"pii":{"modes":{"email":"ask"}}}}}';
		const recipientPolicy = {
			version: 2,
			rules: {
				communication: {
					pii: { modes: { phone: "ask" } },
					instructions: { mode: "review", text: "Keep replies about scheduling." },
				},
			},
		};
		pushDbResult(
			[
				{
					id: "request-1",
					sourceAgentUserId: "agent-1",
					targetAgentUserId: "agent-2",
					status: "pending",
					permissions: sourcePolicy,
				},
			],
			[{ id: "request-1" }],
			[],
			[],
		);

		const res = await jsonPost("/request-1/accept", { policy: recipientPolicy });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "request-1", status: "accepted" });
		const valueCalls = dbOps.filter((op) => op.method === "values");
		expect(
			valueCalls.some((op) => {
				const row = op.args[0] as {
					agentUserId?: string;
					contactUserId?: string;
					policy?: string;
				};
				return (
					row.agentUserId === "agent-1" &&
					row.contactUserId === "agent-2" &&
					row.policy === serializedV2Policy({ email: "ask" })
				);
			}),
		).toBe(true);
		expect(
			valueCalls.some((op) => {
				const row = op.args[0] as {
					agentUserId?: string;
					contactUserId?: string;
					policy?: string;
				};
				return (
					row.agentUserId === "agent-2" &&
					row.contactUserId === "agent-1" &&
					row.policy ===
						serializedV2Policy({ phone: "ask" }, { mode: "review", text: "Keep replies about scheduling." })
				);
			}),
		).toBe(true);
	});

	test("normalizes participant deletion between request read and relationship locking", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		relationshipExclusiveState.inactive = true;
		pushDbResult([
			{
				id: "request-deleted-race",
				sourceAgentUserId: "agent-1",
				targetAgentUserId: "agent-2",
				status: "pending",
				permissions: null,
			},
		]);

		const res = await jsonPost("/request-deleted-race/accept", {});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Contact request has already been responded to" });
	});

	test("recipient admins cannot discover requests still awaiting source approval", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		mockCanManageAgent.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		pushDbResult([
			{
				id: "request-1",
				sourceAgentUserId: "agent-1",
				targetAgentUserId: "agent-2",
				status: "pending_approval",
			},
		]);

		const res = await jsonPost("/request-1/accept", {});

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Contact request not found" });
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
	});
});
