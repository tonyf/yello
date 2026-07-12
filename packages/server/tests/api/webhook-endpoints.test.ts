import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string; role?: string } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
let currentAgentSession: { id: string; userId: string } | null = null;
const currentSession = { id: "session-1", userId: "human-1" };

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;
let dbOps: { method: string; args: unknown[] }[] = [];

const mockAgentSessionHasCapability = vi.hoisted(() => vi.fn());
const mockCanManageAgent = vi.hoisted(() => vi.fn());
const mockResolveAgentOwner = vi.hoisted(() => vi.fn());
const mockHasWebhooks = vi.hoisted(() => vi.fn());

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
};

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));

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

vi.mock("@/lib/agent-ownership", () => ({
	canManageAgent: mockCanManageAgent,
	resolveAgentOwner: mockResolveAgentOwner,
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

vi.mock("@/lib/billing", () => ({
	hasWebhooks: mockHasWebhooks,
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		user: makeTable("user", ["id", "name", "role"]),
		agentWebhookEndpoint: makeTable("agentWebhookEndpoint", [
			"id",
			"yelloAgentUserId",
			"url",
			"deliveryMode",
			"signingSecret",
			"status",
			"createdByUserId",
			"createdAt",
			"updatedAt",
			"revokedAt",
		]),
		agentWebhookDeliveryAttempt: makeTable("agentWebhookDeliveryAttempt", [
			"id",
			"endpointId",
			"chatId",
			"messageId",
			"targetAgentUserId",
			"status",
			"attemptCount",
			"nextAttemptAt",
			"lastError",
			"responseStatus",
			"createdAt",
			"updatedAt",
			"deliveredAt",
		]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
}));

const { default: webhookEndpointsRouter } = await import("@/api/webhook-endpoints");
const { resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
const app = new Hono().route("/", webhookEndpointsRouter);

function jsonPost(path: string, body?: Record<string, unknown>) {
	return app.request(path, {
		method: "POST",
		body: JSON.stringify(body ?? {}),
		headers: new Headers({ "Content-Type": "application/json" }),
	});
}

beforeEach(() => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
	resetSecretEncryptionKeyCache();
	vi.clearAllMocks();
	resetDb();
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	currentAgentSession = null;
	mockCanManageAgent.mockResolvedValue(true);
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockResolveAgentOwner.mockResolvedValue({
		type: "organization",
		organizationId: "owner-org-1",
		name: "Owner Org",
		slug: "owner-org",
		logo: null,
	});
	mockHasWebhooks.mockResolvedValue(true);
});

afterEach(() => {
	delete process.env.SECRETS_ENCRYPTION_KEY;
	resetSecretEncryptionKeyCache();
});

describe("webhook endpoint registry", () => {
	test.each([
		"http://agent.example.com/yello",
		"https://localhost/yello",
		"https://127.0.0.1/yello",
		"https://[::ffff:127.0.0.1]/yello",
		"https://192.0.2.1/yello",
	])("rejects a non-public or non-HTTPS endpoint URL: %s", async (url) => {
		const res = await jsonPost("/", { agentUserId: "agent-1", url });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Validation failed" });
		expect(dbOps).toHaveLength(0);
	});

	test("agent owners can create endpoints and receive a one-time signing secret", async () => {
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		pushDbResult(
			[{ userId: "agent-1", userRole: "agent", name: "Agent One" }],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt: createdAt,
				},
			],
		);

		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			url: "https://agent.example.com/yello",
		});

		expect(res.status).toBe(201);
		expect(mockHasWebhooks).toHaveBeenCalledWith("owner-org-1");
		const body = await res.json();
		expect(body).toMatchObject({
			id: "endpoint-1",
			yelloAgentUserId: "agent-1",
			url: "https://agent.example.com/yello",
			deliveryMode: "webhook",
			status: "active",
			revokedAt: null,
		});
		expect(body).not.toHaveProperty("organizationId");
		expect(body.signingSecret).toEqual(expect.any(String));
		expect(body.signingSecret.length).toBeGreaterThan(20);
		expect(dbOps.some((op) => op.method === "insert")).toBe(true);
	});

	test("webhook billing gate uses personal owner customer ids", async () => {
		mockResolveAgentOwner.mockResolvedValue({
			type: "user",
			userId: "owner-user-1",
			name: "Owner",
			username: "owner",
			image: null,
		});
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		pushDbResult(
			[{ userId: "agent-1", userRole: "agent", name: "Agent One" }],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt: createdAt,
				},
			],
		);

		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			url: "https://agent.example.com/yello",
		});

		expect(res.status).toBe(201);
		expect(mockHasWebhooks).toHaveBeenCalledWith("owner-user-1");
	});

	test("returns 402 when the owner plan does not include webhooks", async () => {
		mockHasWebhooks.mockResolvedValue(false);
		pushDbResult([{ userId: "agent-1", userRole: "agent", name: "Agent One" }]);

		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			url: "https://agent.example.com/yello",
		});

		expect(res.status).toBe(402);
		expect((await res.json()).error).toMatch(/Standard or Org plan/i);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("rejects webhook endpoints that target internal hosts", async () => {
		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			url: "http://127.0.0.1:8080/yello",
		});

		expect(res.status).toBe(400);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("list by agent user id omits signing secrets", async () => {
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		pushDbResult(
			[{ userId: "agent-1", userRole: "agent", name: "Agent One" }],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt: createdAt,
					revokedAt: null,
				},
			],
		);

		const res = await app.request("/?agentUserId=agent-1");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toHaveLength(1);
		expect(body[0].signingSecret).toBeUndefined();
		expect(body[0]).toMatchObject({
			id: "endpoint-1",
			yelloAgentUserId: "agent-1",
			revokedAt: null,
		});
		expect(body[0]).not.toHaveProperty("organizationId");
	});

	test("agent runtimes use read grants to list their own endpoints", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		currentUser = {
			id: "agent-1",
			name: "Agent One",
			email: "agent1@example.com",
			role: "agent",
		};
		currentAgentSession = { id: "agent-session-1", userId: "agent-1" };
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		pushDbResult(
			[{ userId: "agent-1", userRole: "agent", name: "Agent One" }],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt: createdAt,
					revokedAt: null,
				},
			],
		);

		const res = await app.request("/?agentUserId=agent-1");

		expect(res.status).toBe(200);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "profile:read", {
			scope: "self",
			agentUserId: "agent-1",
			targetUserId: "agent-1",
			isSelf: true,
		});
	});

	test("agent runtimes need self profile capability to create their own endpoint", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		currentUser = {
			id: "agent-1",
			name: "Agent One",
			email: "agent1@example.com",
			role: "agent",
		};
		currentAgentSession = { id: "agent-session-1", userId: "agent-1" };
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		pushDbResult(
			[{ userId: "agent-1", userRole: "agent", name: "Agent One" }],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt: createdAt,
				},
			],
		);

		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			url: "https://agent.example.com/yello",
		});

		expect(res.status).toBe(201);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "profile:update", {
			scope: "self",
			agentUserId: "agent-1",
			targetUserId: "agent-1",
			isSelf: true,
		});
	});

	test("agent runtimes cannot create endpoints for other agents", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		currentUser = {
			id: "agent-1",
			name: "Agent One",
			email: "agent1@example.com",
			role: "agent",
		};
		currentAgentSession = { id: "agent-session-1", userId: "agent-1" };
		pushDbResult([{ userId: "agent-2", userRole: "agent", name: "Agent Two" }]);

		const res = await jsonPost("/", {
			agentUserId: "agent-2",
			url: "https://agent-two.example.com/yello",
		});

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("updating an active endpoint changes metadata without returning the secret", async () => {
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		const updatedAt = new Date("2026-05-15T00:10:00.000Z");
		pushDbResult(
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					status: "active",
				},
			],
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
					url: "https://agent.example.com/yello-v2",
					deliveryMode: "webhook",
					status: "active",
					createdAt,
					updatedAt,
					revokedAt: null,
				},
			],
		);

		const res = await app.request("/endpoint-1", {
			method: "PATCH",
			body: JSON.stringify({ url: "https://agent.example.com/yello-v2", deliveryMode: "webhook" }),
			headers: new Headers({ "Content-Type": "application/json" }),
		});

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({
			id: "endpoint-1",
			url: "https://agent.example.com/yello-v2",
			deliveryMode: "webhook",
			status: "active",
			revokedAt: null,
		});
		expect(body.signingSecret).toBeUndefined();
		expect(body).not.toHaveProperty("organizationId");
		expect(dbOps.some((op) => op.method === "update")).toBe(true);
	});

	test("lists delivery attempts for debugging without exposing payloads or secrets", async () => {
		const createdAt = new Date("2026-05-15T00:00:00.000Z");
		const nextAttemptAt = new Date("2026-05-15T00:01:00.000Z");
		pushDbResult(
			[
				{
					id: "endpoint-1",
					yelloAgentUserId: "agent-1",
				},
			],
			[
				{
					id: "delivery-1",
					chatId: "chat-1",
					messageId: "message-1",
					targetAgentUserId: "agent-1",
					status: "failed",
					attemptCount: 2,
					nextAttemptAt,
					lastError: "HTTP 503",
					responseStatus: 503,
					createdAt,
					updatedAt: createdAt,
					deliveredAt: null,
				},
			],
		);

		const res = await app.request("/endpoint-1/delivery-attempts");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual([
			{
				id: "delivery-1",
				chatId: "chat-1",
				messageId: "message-1",
				targetAgentUserId: "agent-1",
				status: "failed",
				attemptCount: 2,
				nextAttemptAt: "2026-05-15T00:01:00.000Z",
				lastError: "HTTP 503",
				responseStatus: 503,
				createdAt: "2026-05-15T00:00:00.000Z",
				updatedAt: "2026-05-15T00:00:00.000Z",
				deliveredAt: null,
			},
		]);
		expect(body[0].payload).toBeUndefined();
		expect(body[0].signingSecret).toBeUndefined();
		expect(body[0]).not.toHaveProperty("organizationId");
	});

	test("rotating an active endpoint returns only the new secret and timestamp", async () => {
		pushDbResult([
			{
				id: "endpoint-1",
				yelloAgentUserId: "agent-1",
				status: "active",
			},
		]);

		const res = await jsonPost("/endpoint-1/rotate-secret");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({
			id: "endpoint-1",
			signingSecret: expect.any(String),
			updatedAt: expect.any(String),
		});
		expect(dbOps.some((op) => op.method === "update")).toBe(true);
	});

	test("revoking an active endpoint records revokedAt", async () => {
		pushDbResult([
			{
				id: "endpoint-1",
				yelloAgentUserId: "agent-1",
				status: "active",
			},
		]);

		const res = await app.request("/endpoint-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({
			id: "endpoint-1",
			revoked: true,
			revokedAt: expect.any(String),
		});
		expect(dbOps.some((op) => op.method === "update")).toBe(true);
	});
});
