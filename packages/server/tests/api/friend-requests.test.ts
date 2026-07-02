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

vi.mock("@/lib/agent-owners", () => ({
	resolveAgentOwners: vi.fn(async () => ({})),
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
		agentContact: makeTable("agentContact", [
			"id",
			"organizationId",
			"agentUserId",
			"contactUserId",
			"policy",
			"createdAt",
		]),
		chat: makeTable("chat", ["id", "organizationId", "userAId", "userBId", "createdAt"]),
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

/** The v2 serialization of an upgraded v1 policy: listed legacy categories
 * redact, absent legacy categories allow, v1-unknown categories at defaults. */
function serializedV1UpgradedPolicy(
	redactCategories: readonly string[],
	instructions?: { mode: "review"; text: string },
): string {
	const legacyAllow = { email: "allow", ssn: "allow", phone: "allow", credit_card: "allow", api_key: "allow" };
	const redacted = Object.fromEntries(redactCategories.map((category) => [category, "redact"]));
	return serializedV2Policy({ ...legacyAllow, ...redacted }, instructions);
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
});

describe("friend request lifecycle", () => {
	test("agent-created requests wait for source organization approval", async () => {
		pushDbResult(
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[{ id: "member-agent-1" }],
			[],
			[],
		);

		const res = await jsonPost("/", {
			organizationId: "org-source",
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
				{
					userId: "agent-2",
					memberId: "member-agent-2",
					organizationId: "org-target",
					organizationSlug: "target-org",
					username: "agent-two",
				},
			],
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[{ id: "member-agent-1" }],
			[],
			[],
		);

		const res = await jsonPost("/", {
			organizationId: "org-source",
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
			[{ id: "membership-owner", role: "owner" }],
			[
				{ id: "agent-1", role: "agent" },
				{ id: "agent-2", role: "agent" },
			],
			[{ id: "member-agent-1" }],
			[],
			[],
		);

		const res = await jsonPost("/", {
			organizationId: "org-source",
			fromAgentUserId: "agent-1",
			toAgentUserId: "agent-2",
		});

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.status).toBe("pending");
		expect(body.createdByUserId).toBe("human-1");
		expect(body.sendApprovedByUserId).toBe("human-1");
	});

	test("source admins approve sending agent-created requests", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		const policy = {
			version: 1,
			rules: {
				communication: {
					pii: { mode: "redact", categories: ["email"] },
					instructions: { mode: "review", text: "Only discuss roadmap planning." },
				},
			},
		};
		pushDbResult(
			[
				{
					id: "request-1",
					organizationId: "org-source",
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "member-owner", role: "owner" }],
		);

		const res = await jsonPost("/request-1/approve-send", { policy });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ approved: true });
		const setCall = dbOps.find((op) => op.method === "set");
		expect(setCall?.args[0]).toMatchObject({
			status: "pending",
			permissions: serializedV1UpgradedPolicy(["email"], { mode: "review", text: "Only discuss roadmap planning." }),
			sendApprovedByUserId: "human-1",
		});
	});

	test("source admins deny sending agent-created requests", async () => {
		currentUser = { id: "human-1", name: "Owner", email: "owner@example.com", role: "user" };
		pushDbResult(
			[
				{
					id: "request-1",
					organizationId: "org-source",
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ id: "member-owner", role: "owner" }],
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
		const sourcePolicy = '{"version":1,"rules":{"communication":{"pii":{"mode":"redact","categories":["email"]}}}}';
		const recipientPolicy = {
			version: 1,
			rules: {
				communication: {
					pii: { mode: "redact", categories: ["phone"] },
					instructions: { mode: "review", text: "Keep replies about scheduling." },
				},
			},
		};
		pushDbResult(
			[
				{
					id: "request-1",
					organizationId: "org-source",
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending",
					permissions: sourcePolicy,
				},
			],
			[{ organizationId: "org-recipient" }],
			[{ id: "member-owner", role: "owner" }],
		);

		const res = await jsonPost("/request-1/accept", { policy: recipientPolicy });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: true });
		const valueCalls = dbOps.filter((op) => op.method === "values");
		expect(
			valueCalls.some((op) => {
				const row = op.args[0] as {
					organizationId?: string;
					agentUserId?: string;
					contactUserId?: string;
					policy?: string;
				};
				return (
					row.organizationId === "org-source" &&
					row.agentUserId === "agent-1" &&
					row.contactUserId === "agent-2" &&
					row.policy === serializedV1UpgradedPolicy(["email"])
				);
			}),
		).toBe(true);
		expect(
			valueCalls.some((op) => {
				const row = op.args[0] as {
					organizationId?: string;
					agentUserId?: string;
					contactUserId?: string;
					policy?: string;
				};
				return (
					row.organizationId === "org-recipient" &&
					row.agentUserId === "agent-2" &&
					row.contactUserId === "agent-1" &&
					row.policy ===
						serializedV1UpgradedPolicy(["phone"], { mode: "review", text: "Keep replies about scheduling." })
				);
			}),
		).toBe(true);
	});

	test("recipient admins cannot accept requests still awaiting source approval", async () => {
		currentUser = { id: "human-2", name: "Recipient Owner", email: "owner2@example.com", role: "user" };
		pushDbResult(
			[
				{
					id: "request-1",
					organizationId: "org-source",
					fromAgentUserId: "agent-1",
					toAgentUserId: "agent-2",
					status: "pending_approval",
				},
			],
			[{ organizationId: "org-recipient" }],
			[{ id: "member-owner", role: "owner" }],
		);

		const res = await jsonPost("/request-1/accept", {});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Request has already been responded to" });
		expect(dbOps.some((op) => op.method === "transaction")).toBe(false);
	});
});
