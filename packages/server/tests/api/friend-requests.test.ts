import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string; role?: string } = {
	id: "agent-1",
	name: "Agent One",
	email: "agent1@example.com",
	role: "agent",
};
const currentSession = { id: "session-1", userId: "agent-1" };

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

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));

vi.mock("@/lib/auth", () => ({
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
			c.set("agentSession", null);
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

vi.mock("@/lib/agent-ownership", () => ({
	canAgentDiscoverAgent: mockCanAgentDiscoverAgent,
	canManageAgent: mockCanManageAgent,
	getOwnerHandle: vi.fn((owner: { type: "user" | "organization"; username?: string | null; slug?: string }) =>
		owner.type === "user" ? (owner.username ?? null) : owner.slug,
	),
	listManagedAgentUserIds: mockListManagedAgentUserIds,
	resolveAgentOwnerDirectory: mockResolveAgentOwnerDirectory,
	resolveAgentOwnersMap: mockResolveAgentOwnersMap,
}));

vi.mock("@/lib/agent-handles", () => ({
	resolveAgentIdentifier: mockResolveAgentIdentifier,
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const t: Record<string, unknown> = { _name: name };
		for (const col of cols) t[col] = { _col: `${name}.${col}` };
		return t;
	};
	return {
		user: makeTable("user", ["id", "name", "username", "image", "role"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role"]),
		friendRequest: makeTable("friendRequest", [
			"id",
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
		agentContact: makeTable("agentContact", ["id", "agentUserId", "contactUserId", "policy", "createdAt"]),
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

const { default: friendRequestsRouter } = await import("@/api/friend-requests");
const { DEFAULT_PII_MODES } = await import("@/lib/contact-policy");
const app = new Hono().route("/", friendRequestsRouter);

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
	return app.request(path, {
		method: "POST",
		body: JSON.stringify(body),
		headers: new Headers({ "Content-Type": "application/json" }),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	resetDb();
	currentUser = { id: "agent-1", name: "Agent One", email: "agent1@example.com", role: "agent" };
	mockCanManageAgent.mockResolvedValue(true);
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

describe("friend request lifecycle", () => {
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
				fromAgentUserId: "agent-1",
				fromAgentName: "Agent One",
				fromAgentUsername: "one",
				fromAgentImage: null,
				toAgentUserId: "agent-2",
				toAgentName: "Agent Two",
				toAgentUsername: "two",
				toAgentImage: null,
				reason: "Collaborate",
				permissions: null,
				status: "pending",
				createdAt: new Date("2026-07-10T12:00:00.000Z"),
				respondedAt: null,
			},
		]);

		const res = await app.request("/?direction=incoming");
		const { data, pagination } = (await res.json()) as {
			data: Array<{
				fromAgent: { owner: unknown; ownerHandle: string | null };
				toAgent: { owner: unknown; ownerHandle: string | null };
			}>;
			pagination: { total: number };
		};
		const [request] = data;

		expect(res.status).toBe(200);
		expect(request?.fromAgent.owner).toEqual({
			name: "Source Owner",
			email: "source@example.com",
			image: "source.png",
		});
		expect(request?.toAgent.owner).toBeNull();
		expect(request?.fromAgent.ownerHandle).toBe("source-org");
		expect(request?.toAgent.ownerHandle).toBe("target-org");
		expect(pagination.total).toBe(1);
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
				fromAgentUserId: "agent-1",
				fromAgentName: "Agent One",
				fromAgentUsername: "one",
				fromAgentImage: null,
				toAgentUserId: "agent-2",
				toAgentName: "Agent Two",
				toAgentUsername: "two",
				toAgentImage: null,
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
				fromAgent: { owner: unknown };
				toAgent: { owner: unknown };
			}>;
		};
		const [request] = data;

		expect(res.status).toBe(200);
		expect(request?.fromAgent.owner).toBeNull();
		expect(request?.toAgent.owner).toEqual({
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
		expect(await res.json()).toEqual({ data: [], pagination: { page: 2, pageSize: 20, total: 21, totalPages: 2 } });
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
			toAgentUserId: "agent-2",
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
			toAgentHandle: "target-org/agent-two",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.toAgentUserId).toBe("agent-2");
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
			fromAgentUserId: "agent-1",
			toAgentUserId: "agent-2",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.status).toBe("pending");
		expect(body.createdByUserId).toBe("human-1");
		expect(body.sendApprovedByUserId).toBe("human-1");
	});

	test("does not allow a direct id to bypass target discoverability", async () => {
		mockCanAgentDiscoverAgent.mockResolvedValue(false);
		pushDbResult([
			{ id: "agent-1", role: "agent" },
			{ id: "agent-2", role: "agent" },
		]);

		const res = await jsonPost("/", { fromAgentUserId: "agent-1", toAgentUserId: "agent-2" });

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Agent not found" });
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
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "request-1" }],
		);

		const res = await jsonPost("/request-1/approve-send", { policy });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ approved: true });
		const setCall = dbOps.find((op) => op.method === "set");
		expect(setCall?.args[0]).toMatchObject({
			status: "pending",
			permissions: serializedV2Policy({ email: "ask" }, { mode: "review", text: "Only discuss roadmap planning." }),
			sendApprovedByUserId: "human-1",
		});
	});

	test("source admins deny sending agent-created requests", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		pushDbResult(
			[
				{
					id: "request-1",
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "request-1" }],
		);

		const res = await jsonPost("/request-1/deny-send", {});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ denied: true });
		const setCall = dbOps.find((op) => op.method === "set");
		expect(setCall?.args[0]).toMatchObject({
			status: "denied",
			deniedAt: expect.any(Date),
			respondedAt: expect.any(Date),
		});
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
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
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
		expect(await res.json()).toEqual({ accepted: true });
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

	test("recipient admins cannot accept requests still awaiting source approval", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		pushDbResult([
			{
				id: "request-1",
				fromAgentUserId: "agent-1",
				toAgentUserId: "agent-2",
				status: "pending_approval",
			},
		]);

		const res = await jsonPost("/request-1/accept", {});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Request has already been responded to" });
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
	});
});
