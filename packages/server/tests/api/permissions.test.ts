import { encryptSecret, resetSecretEncryptionKeyCache } from "@server/infra/secret-encryption";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");

let currentUser: { id: string; name: string; email: string } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
let currentAgentSession: unknown = null;

// --- ordered chainable db mock ---
let dbResults: unknown[][] = [];
let dbResultIndex = 0;
let dbOps: { method: string; args: unknown[] }[] = [];
function pushDbResult(...results: unknown[][]) {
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
		get(_t, prop) {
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
	return proxy as Record<string, (...a: unknown[]) => unknown>;
}
const mockDb = {
	select: (...a: unknown[]) => {
		dbOps.push({ method: "select", args: a });
		return createChainableMock();
	},
	insert: (...a: unknown[]) => {
		dbOps.push({ method: "insert", args: a });
		return createChainableMock();
	},
	update: (...a: unknown[]) => {
		dbOps.push({ method: "update", args: a });
		return createChainableMock();
	},
	transaction: async (callback: (tx: typeof mockDb) => Promise<unknown>) => callback(mockDb),
};

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		chatPolicy: makeTable("chatPolicy", ["id", "chatId", "senderUserId", "policy"]),
		chatShareGrant: makeTable("chatShareGrant", [
			"id",
			"chatId",
			"agentUserId",
			"contactUserId",
			"category",
			"valueHash",
			"encryptedValue",
			"revokedAt",
			"createdAt",
		]),
		chatPermissionRequest: makeTable("chatPermissionRequest", [
			"id",
			"chatId",
			"agentUserId",
			"category",
			"valueHash",
			"status",
			"relationshipGeneration",
			"preview",
			"context",
		]),
	};
});
vi.mock("drizzle-orm", () => ({
	eq: (...a: unknown[]) => ({ _op: "eq", a }),
	and: (...a: unknown[]) => ({ _op: "and", a }),
	isNull: (...a: unknown[]) => ({ _op: "isNull", a }),
	inArray: (...a: unknown[]) => ({ _op: "inArray", a }),
}));

const mockAgentSessionHasCapability = vi.fn(() => true);
const mockCanManageAgent = vi.fn(async () => true);
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: (...a: unknown[]) => mockAgentSessionHasCapability(...a),
	requireAuth: vi.fn(async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("agentSession", currentAgentSession);
		await next();
	}),
}));

vi.mock("@server/features/agents/agent-ownership", () => ({
	canManageAgent: (...a: unknown[]) => mockCanManageAgent(...(a as [])),
}));

const chatRow = { id: "chat-1", userAId: "agent-1", userBId: "agent-2" };
const mockGetChatDetail = vi.fn(async () => chatRow as typeof chatRow | null);
const mockGetAgentChatCommunicationScope = vi.fn(async () => "contacts" as const);
class MockContactRelationshipRequiredError extends Error {}
const mockAssertChatMutationAllowed = vi.fn(async () => "contacts" as const);
let relationshipMutationActive = false;
vi.mock("@server/features/chat/chats", () => ({
	assertChatMutationAllowed: (...a: unknown[]) => mockAssertChatMutationAllowed(...a),
	withChatMutationRelationship: async (
		chat: unknown,
		callback: (scope: "internal" | "contacts", relationshipGeneration: number | null) => unknown,
	) => {
		relationshipMutationActive = true;
		try {
			const scope = await mockAssertChatMutationAllowed(chat);
			return await callback(scope, scope === "internal" ? null : 1);
		} finally {
			relationshipMutationActive = false;
		}
	},
	canAccessChat: async (
		caller: { id: string; role?: string | null },
		chat: { userAId: string; userBId: string },
		opts: { agentSession?: unknown },
	) => {
		if (chat.userAId === caller.id || chat.userBId === caller.id) return true;
		if (opts.agentSession || caller.role === "agent") return false;
		return (await mockCanManageAgent(caller.id, chat.userAId)) || (await mockCanManageAgent(caller.id, chat.userBId));
	},
	getChatDetail: (...a: unknown[]) => mockGetChatDetail(...(a as [])),
	getAgentChatCommunicationScope: (...a: unknown[]) => mockGetAgentChatCommunicationScope(...(a as [])),
	getDirectionalContactPolicy: vi.fn(async () => null),
	ContactRelationshipRequiredError: MockContactRelationshipRequiredError,
	isChatParticipant: (chat: { userAId: string; userBId: string }, userId: string) =>
		chat.userAId === userId || chat.userBId === userId,
	otherParticipant: (chat: { userAId: string; userBId: string }, userId: string) =>
		chat.userAId === userId ? chat.userBId : chat.userAId,
	permissionRequestCapabilityContext: async (
		agentSession: unknown,
		chat: { userAId: string; userBId: string },
		agentUserId: string,
	) => {
		const communicationScope = agentSession
			? await mockGetAgentChatCommunicationScope(agentSession, chat)
			: undefined;
		return {
			scope: "self",
			agentUserId,
			targetUserId: agentUserId,
			isSelf: true,
			...(communicationScope ? { communicationScope } : {}),
		};
	},
	emitChatControlEvent: async (chatId: string, event: string, senderUserId: string, refId: string | null) => {
		await mockAppendChatControlEvent({ chatId, event, senderUserId, refId });
	},
}));

vi.mock("@server/features/notifications", () => ({ notifyPiiShareRequested: vi.fn() }));

const mockAppendChatControlEvent = vi.fn(async () => {});
vi.mock("@server/features/chat/s2-chat", () => ({
	appendChatControlEvent: (...a: unknown[]) => mockAppendChatControlEvent(...(a as [])),
}));

vi.mock("@server/infra/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (b: unknown, s: number) => Response },
	) => {
		if (!result.success) return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
	},
}));

const { default: permissionsRouter, permissionRequests } = await import("@server/api/permissions");
const { hashShareValueForCategory } = await import("@server/features/chat/chat-permissions");
const app = new Hono().route("/chats", permissionsRouter).route("/permission-requests", permissionRequests);

function req(method: string, path: string, body?: Record<string, unknown>) {
	const decision = path.match(/^\/permissions\/requests\/([^/]+)\/(approve|deny)$/);
	const requestPath = decision ? `/permission-requests/${decision[1]}` : path;
	const requestMethod = decision ? "PATCH" : method;
	const requestBody = decision ? { status: decision[2] === "approve" ? "approved" : "denied" } : body;
	return app.request(requestPath, {
		method: requestMethod,
		headers: new Headers({ "Content-Type": "application/json" }),
		body: requestBody ? JSON.stringify(requestBody) : undefined,
	});
}

beforeEach(() => {
	process.env.SECRETS_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
	resetSecretEncryptionKeyCache();
	resetDb();
	vi.clearAllMocks();
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	currentAgentSession = null;
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCanManageAgent.mockResolvedValue(true);
	mockGetChatDetail.mockResolvedValue(chatRow);
	mockGetAgentChatCommunicationScope.mockResolvedValue("contacts");
	mockAssertChatMutationAllowed.mockResolvedValue("contacts");
	relationshipMutationActive = false;
});

describe("PUT /chats/:chatId/policy", () => {
	test("rejects policy mutation after contact removal without side effects", async () => {
		mockAssertChatMutationAllowed.mockRejectedValueOnce(new MockContactRelationshipRequiredError("removed"));
		const res = await req("PUT", "/chats/chat-1/policy", { senderUserId: "agent-1", pii: { email: "ask" } });
		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(mockAppendChatControlEvent).not.toHaveBeenCalled();
	});

	test("the sender's owner can set per-category modes", async () => {
		// insert (upsert) await, then getChatPolicy select
		pushDbResult([], [{ policy: '{"version":1,"pii":{"email":"ask"}}' }]);
		const res = await req("PUT", "/chats/chat-1/policy", { senderUserId: "agent-1", pii: { email: "ask" } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { modes: Record<string, string> };
		expect(body.modes.email).toBe("ask");
		expect(dbOps.some((op) => op.method === "insert")).toBe(true);
		expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				event: "policy.updated",
				senderUserId: "agent-1",
				refId: null,
			}),
		);
	});

	test("non-managers cannot edit chat policy", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		const res = await req("PUT", "/chats/chat-1/policy", { senderUserId: "agent-1", pii: { email: "ask" } });
		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(mockAppendChatControlEvent).not.toHaveBeenCalled();
	});

	test("agent runtimes cannot edit policy even when their owner relationship would otherwise allow it", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };

		const res = await req("PUT", "/chats/chat-1/policy", { senderUserId: "agent-1", pii: { email: "ask" } });

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(mockAppendChatControlEvent).not.toHaveBeenCalled();
	});
});

describe("POST /chats/:chatId/permissions/requests", () => {
	test("a participant agent can request permission with context", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		mockGetAgentChatCommunicationScope.mockResolvedValue("internal");
		// upsert ... returning() reflects the persisted row (real id + status)
		pushDbResult([{ id: "req-stored", status: "pending" }]);
		const res = await req("POST", "/chats/chat-1/permissions/requests", {
			category: "email",
			value: "tony@example.com",
			context: "billing email for the invoice",
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string; category: string; preview: string; status: string };
		expect(body).toMatchObject({ id: "req-stored", category: "email", status: "pending" });
		expect(body.preview).toBe("t***@example.com");
		expect(mockGetAgentChatCommunicationScope).toHaveBeenCalledWith(currentAgentSession, chatRow);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "data:request", {
			scope: "self",
			agentUserId: "agent-1",
			targetUserId: "agent-1",
			isSelf: true,
			communicationScope: "internal",
		});
		expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				event: "permission.request.created",
				senderUserId: "agent-1",
				refId: "req-stored",
			}),
		);
	});

	test("a requestId belonging to another chat is not found and emits nothing", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		pushDbResult([{ id: "req-x", chatId: "chat-2", agentUserId: "agent-1", status: "pending" }]);
		const res = await req("POST", "/chats/chat-1/permissions/requests", {
			requestId: "req-x",
			context: "cross-chat context",
		});
		expect(res.status).toBe(404);
		expect(dbOps.some((op) => op.method === "update")).toBe(false);
		expect(mockAppendChatControlEvent).not.toHaveBeenCalled();
	});

	test("re-requesting a denied value returns the existing id and denied status", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		// conflict: returning() carries the existing denied row
		pushDbResult([{ id: "req-existing", status: "denied" }]);
		const res = await req("POST", "/chats/chat-1/permissions/requests", {
			category: "email",
			value: "tony@example.com",
			context: "please reconsider",
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string; status: string };
		expect(body).toMatchObject({ id: "req-existing", status: "denied" });
	});

	test("normalizes values before hashing new permission requests", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		pushDbResult([{ id: "req-stored", status: "pending" }]);

		const res = await req("POST", "/chats/chat-1/permissions/requests", {
			category: "phone",
			value: "+1 555 123 4567",
			context: "callback number",
		});

		expect(res.status).toBe(201);
		const values = dbOps.find((op) => op.method === "values")?.args[0] as { valueHash?: string } | undefined;
		expect(values?.valueHash).toBe(await hashShareValueForCategory("phone", "555-123-4567"));
	});

	test("an agent without data:request is rejected", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		mockAgentSessionHasCapability.mockReturnValue(false);
		const res = await req("POST", "/chats/chat-1/permissions/requests", {
			category: "email",
			value: "tony@example.com",
		});
		expect(res.status).toBe(403);
	});
});

describe("approve / deny", () => {
	const pendingRequest = {
		id: "req-1",
		chatId: "chat-1",
		agentUserId: "agent-1",
		contactUserId: "agent-2",
		category: "email",
		valueHash: "hash-1",
		status: "pending",
		relationshipGeneration: 1,
	};

	test("approve creates a grant and flips the request to approved", async () => {
		pushDbResult([pendingRequest], [{ id: "grant-new" }], [{ id: "req-1" }]);
		const res = await req("POST", "/permissions/requests/req-1/approve");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { approved: boolean; grantId: string };
		expect(body.approved).toBe(true);
		expect(body.grantId).toBe("grant-new");
		expect(dbOps.filter((op) => op.method === "insert")).toHaveLength(1);
		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(1);
		expect(dbOps.some((op) => op.method === "onConflictDoUpdate")).toBe(false);
		expect(dbOps.some((op) => op.method === "onConflictDoNothing")).toBe(true);
		expect(dbOps.find((op) => op.method === "set")?.args[0]).not.toHaveProperty("revokedAt");
		// The emit is awaited before the relationship reservation and response settle.
		await vi.waitFor(() =>
			expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					chatId: "chat-1",
					event: "permission.request.decided",
					senderUserId: "agent-1",
					refId: "req-1",
				}),
			),
		);
	});

	test("re-approval after revoke inserts a new grant row instead of resurrecting the old one", async () => {
		pushDbResult([pendingRequest], [{ id: "grant-new-after-revoke" }], [{ id: "req-1" }]);

		const res = await req("POST", "/permissions/requests/req-1/approve");

		expect(res.status).toBe(200);
		expect((await res.json()) as { approved: boolean; grantId: string }).toEqual({
			approved: true,
			grantId: "grant-new-after-revoke",
		});
		const values = dbOps.find((op) => op.method === "values")?.args[0] as
			| { id?: string; revokedAt?: Date }
			| undefined;
		expect(values?.id).toBeTruthy();
		expect(values?.id).not.toBe("grant-old-revoked");
		expect(values).not.toHaveProperty("revokedAt");
		expect(dbOps.some((op) => op.method === "onConflictDoUpdate")).toBe(false);
	});

	test("approving when an active grant already exists returns that active grant id", async () => {
		pushDbResult([pendingRequest], [], [{ id: "grant-active" }], [{ id: "req-1" }]);

		const res = await req("POST", "/permissions/requests/req-1/approve");

		expect(res.status).toBe(200);
		expect((await res.json()) as { approved: boolean; grantId: string }).toEqual({
			approved: true,
			grantId: "grant-active",
		});
		expect(dbOps.filter((op) => op.method === "select")).toHaveLength(2);
		expect(
			dbOps
				.filter((op) => op.method === "where")
				.some((op) => JSON.stringify(op.args).includes("chatShareGrant.revokedAt")),
		).toBe(true);
		expect(
			dbOps
				.filter((op) => op.method === "where")
				.some((op) => JSON.stringify(op.args).includes("chatShareGrant.agentUserId")),
		).toBe(true);
	});

	test("a counterpart-owned active grant does not block a new sender-owned grant", async () => {
		pushDbResult([pendingRequest], [{ id: "grant-sender-owned" }], [{ id: "req-1" }]);

		const res = await req("POST", "/permissions/requests/req-1/approve");

		expect(res.status).toBe(200);
		expect((await res.json()) as { approved: boolean; grantId: string }).toEqual({
			approved: true,
			grantId: "grant-sender-owned",
		});
		const values = dbOps.find((op) => op.method === "values")?.args[0] as { agentUserId?: string } | undefined;
		expect(values?.agentUserId).toBe("agent-1");
		expect(dbOps.filter((op) => op.method === "select")).toHaveLength(1);
	});

	test("approve fails when the request is already decided", async () => {
		pushDbResult([{ ...pendingRequest, status: "approved" }]);
		const res = await req("POST", "/permissions/requests/req-1/approve");
		expect(res.status).toBe(400);
	});

	test("non-managers cannot approve", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([pendingRequest]);
		const res = await req("POST", "/permissions/requests/req-1/approve");
		expect(res.status).toBe(403);
	});

	test("agent runtimes cannot approve sharing requests", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		pushDbResult([pendingRequest]);

		const res = await req("POST", "/permissions/requests/req-1/approve");

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert" || op.method === "update")).toBe(false);
	});

	test("deny marks the request denied", async () => {
		pushDbResult([pendingRequest], [{ id: "req-1" }]);
		const res = await req("POST", "/permissions/requests/req-1/deny");
		expect(res.status).toBe(200);
		expect((await res.json()) as { denied: boolean }).toEqual({ denied: true });
		await vi.waitFor(() =>
			expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
				expect.objectContaining({ event: "permission.request.decided", senderUserId: "agent-1", refId: "req-1" }),
			),
		);
	});

	test("deny awaits the control event while the relationship reservation is active", async () => {
		let releaseEvent!: () => void;
		const eventBlocked = new Promise<void>((resolve) => {
			releaseEvent = resolve;
		});
		let eventStarted!: () => void;
		const eventCalled = new Promise<void>((resolve) => {
			eventStarted = resolve;
		});
		mockAppendChatControlEvent.mockImplementationOnce(async () => {
			expect(relationshipMutationActive).toBe(true);
			eventStarted();
			await eventBlocked;
		});
		pushDbResult([pendingRequest], [{ id: "req-1" }]);
		let responseSettled = false;
		const responsePromise = req("POST", "/permissions/requests/req-1/deny").then((response) => {
			responseSettled = true;
			return response;
		});

		await eventCalled;
		await Promise.resolve();
		expect(responseSettled).toBe(false);
		expect(relationshipMutationActive).toBe(true);
		releaseEvent();
		expect((await responsePromise).status).toBe(200);
		expect(relationshipMutationActive).toBe(false);
	});

	test("agent runtimes cannot deny sharing requests", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		pushDbResult([pendingRequest]);

		const res = await req("POST", "/permissions/requests/req-1/deny");

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "update")).toBe(false);
	});
});

describe("DELETE /chats/:chatId/permissions/grants/:id", () => {
	test("the sender's owner can revoke a grant", async () => {
		pushDbResult([{ id: "grant-1", chatId: "chat-1", agentUserId: "agent-1", revokedAt: null }], []);
		const res = await req("DELETE", "/chats/chat-1/permissions/grants/grant-1");
		expect(res.status).toBe(200);
		expect((await res.json()) as { revoked: boolean }).toMatchObject({ revoked: true });
		expect(dbOps.some((op) => op.method === "update")).toBe(true);
		expect(dbOps.find((op) => op.method === "set")?.args[0]).toMatchObject({
			encryptedValue: null,
			revokedAt: expect.any(Date),
		});
		await vi.waitFor(() =>
			expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
				expect.objectContaining({ event: "permission.grant.revoked", senderUserId: "agent-1", refId: "grant-1" }),
			),
		);
	});

	test("revoking a missing grant is a 404", async () => {
		pushDbResult([]);
		const res = await req("DELETE", "/chats/chat-1/permissions/grants/grant-1");
		expect(res.status).toBe(404);
	});

	test("agent runtimes cannot revoke sharing grants", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		pushDbResult([{ id: "grant-1", chatId: "chat-1", agentUserId: "agent-1", revokedAt: null }]);

		const res = await req("DELETE", "/chats/chat-1/permissions/grants/grant-1");

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "update")).toBe(false);
	});
});

describe("GET /chats/:chatId/permissions/reveals", () => {
	test("participant agent sessions use the chat read communication scope", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		mockGetAgentChatCommunicationScope.mockResolvedValue("internal");
		pushDbResult([]);

		const res = await req("GET", "/chats/chat-1/permissions/reveals");

		expect(res.status).toBe(200);
		expect(mockGetAgentChatCommunicationScope).toHaveBeenCalledWith(currentAgentSession, chatRow);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "chats:read", {
			scope: "owner",
			communicationScope: "internal",
		});
	});

	test("a participant can reveal active grants and sees revoked grants as dark", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		const revokedAt = new Date("2026-04-18T12:00:00.000Z");
		const encryptedValue = await encryptSecret("tony@example.com");
		pushDbResult([
			{
				id: "grant-active",
				category: "email",
				encryptedValue,
				revokedAt: null,
			},
			{
				id: "grant-revoked",
				category: "phone",
				encryptedValue: "212-555-1212",
				revokedAt,
			},
		]);

		const res = await req("GET", "/chats/chat-1/permissions/reveals");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			chatId: "chat-1",
			reveals: [
				{ id: "grant-active", category: "email", value: "tony@example.com", revokedAt: null },
				{ id: "grant-revoked", category: "phone", value: null, revokedAt: revokedAt.toISOString() },
			],
		});
	});

	test("a non-participant cannot reveal grants", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		const res = await req("GET", "/chats/chat-1/permissions/reveals");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "You do not have permission to reveal chat permissions" });
		expect(dbOps.some((op) => op.method === "select")).toBe(false);
	});

	test("a non-participant manager can reveal grants", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([]);

		const res = await req("GET", "/chats/chat-1/permissions/reveals");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ chatId: "chat-1", reveals: [] });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("a participant agent runtime without chats:read cannot reveal grants", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		mockAgentSessionHasCapability.mockReturnValue(false);

		const res = await req("GET", "/chats/chat-1/permissions/reveals");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires chats:read" });
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "chats:read", {
			scope: "owner",
			communicationScope: "contacts",
		});
		expect(dbOps.some((op) => op.method === "select")).toBe(false);
	});
});

describe("GET /chats/:chatId/permissions", () => {
	test("the sender agent can read its own modes, grants, and requests", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "a@x.com" };
		currentAgentSession = { agent: {} };
		// getChatPolicy select, then grants select, then requests select
		pushDbResult(
			[{ policy: '{"version":1,"pii":{"email":"ask"}}' }],
			[{ id: "grant-1", category: "email", valueHash: "h", createdAt: new Date() }],
			[{ id: "req-1", kind: "pii", category: "email", preview: "t***@x.com", status: "pending" }],
		);
		const res = await req("GET", "/chats/chat-1/permissions");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { modes: Record<string, string>; grants: unknown[]; requests: unknown[] };
		expect(body.modes.email).toBe("ask");
		expect(body.grants).toHaveLength(1);
		expect(body.requests).toHaveLength(1);
		expect(mockGetAgentChatCommunicationScope).toHaveBeenCalledWith(currentAgentSession, chatRow);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "data:request", {
			scope: "self",
			agentUserId: "agent-1",
			targetUserId: "agent-1",
			isSelf: true,
			communicationScope: "contacts",
		});
	});
});
