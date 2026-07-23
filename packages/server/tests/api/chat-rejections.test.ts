import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
let currentAgentSession: unknown = null;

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
	delete: (...args: unknown[]) => {
		dbOps.push({ method: "delete", args });
		return createChainableMock();
	},
	update: (...args: unknown[]) => {
		dbOps.push({ method: "update", args });
		return createChainableMock();
	},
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
		agentContact: makeTable("agentContact", ["id", "agentUserId", "contactUserId", "policy"]),
		agentOwnership: makeTable("agentOwnership", ["agentUserId", "ownerType", "ownerUserId", "ownerOrgId"]),
		chat: makeTable("chat", ["id", "userAId", "userBId", "createdAt"]),
		chatMessageRejection: makeTable("chatMessageRejection", [
			"id",
			"chatId",
			"authorUserId",
			"recipientUserId",
			"clientMessageId",
			"reason",
			"categories",
			"permissionRequestIds",
			"detail",
			"redactedContent",
			"createdAt",
			"expiresAt",
		]),
		chatPermissionRequest: makeTable("chatPermissionRequest", [
			"id",
			"chatId",
			"agentUserId",
			"contactUserId",
			"kind",
			"category",
			"valueHash",
			"preview",
			"context",
			"status",
			"requestedByUserId",
			"decidedByUserId",
			"createdAt",
			"decidedAt",
			"expiresAt",
		]),
		chatPolicy: makeTable("chatPolicy", ["id", "chatId", "senderUserId", "policy"]),
		chatReadCursor: makeTable("chatReadCursor", ["id", "chatId", "userId", "lastReadSeqNum", "updatedAt"]),
		chatShareGrant: makeTable("chatShareGrant", [
			"id",
			"chatId",
			"agentUserId",
			"contactUserId",
			"category",
			"valueHash",
			"encryptedValue",
			"grantedByUserId",
			"createdAt",
			"revokedAt",
		]),
		member: makeTable("member", ["id", "organizationId", "userId", "role"]),
		organization: makeTable("organization", ["id", "name", "slug"]),
		user: makeTable("user", ["id", "name", "image", "username", "role", "banned"]),
	};
});

vi.mock("drizzle-orm", () => ({
	aliasedTable: (table: unknown, alias: string) => ({
		...(table && typeof table === "object" ? table : {}),
		_alias: alias,
	}),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	asc: (...args: unknown[]) => ({ _op: "asc", args }),
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	gt: (...args: unknown[]) => ({ _op: "gt", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
}));

const mockAgentSessionHasCapability = vi.fn(() => true);
const mockCanManageAgent = vi.fn(async () => false);
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: (...args: unknown[]) => mockAgentSessionHasCapability(...args),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1", userId: currentUser.id });
		c.set("agentSession", currentAgentSession);
		await next();
	}),
}));

vi.mock("@server/features/agents/agent-ownership", () => ({
	canManageAgent: (...args: unknown[]) => mockCanManageAgent(...(args as [])),
	getAgentOwnerAccessForTargets: async (callerUserId: string, agentUserIds: string[]) => {
		const allowed = await Promise.all(
			agentUserIds.map(
				async (agentUserId) => [agentUserId, await mockCanManageAgent(callerUserId, agentUserId)] as const,
			),
		);
		const accessible = allowed.filter(([, canManage]) => canManage).map(([agentUserId]) => agentUserId);
		return { manageable: new Set(accessible), readable: new Set(accessible) };
	},
	getOwnerHandle: vi.fn(() => null),
	listManagedAgentUserIds: vi.fn(async () => []),
	resolveAgentOwnersMap: vi.fn(async () => ({})),
}));

vi.mock("@server/features/notifications", () => ({ notifyPiiShareRequested: vi.fn() }));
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
const mockAppendChatControlEvent = vi.fn(async () => {});
vi.mock("@server/features/chat/s2-chat", () => ({
	appendChatControlEvent: (...a: unknown[]) => mockAppendChatControlEvent(...(a as [])),
	appendChatMessage: vi.fn(),
	deleteS2ChatStream: vi.fn(),
	issueS2ChatAccessToken: vi.fn(),
	sha256Base64Url: vi.fn(),
	signChatMessage: vi.fn(),
}));
vi.mock("@server/features/webhooks/webhook-delivery", () => ({
	enqueueWebhookDeliveriesForMessage: vi.fn(),
}));
vi.mock("@server/features/chat/chat-send-outbox", () => ({
	ChatSendConflictError: class ChatSendConflictError extends Error {},
	ChatSendRecoveringError: class ChatSendRecoveringError extends Error {},
	ChatSendRelationshipGenerationError: class ChatSendRelationshipGenerationError extends Error {},
	sendRecoverableChatMessage: async (input: { prepare: () => Promise<unknown> }) => input.prepare(),
}));
vi.mock("@server/features/chat/chats", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/chat/chats")>()),
	assertChatMutationAllowed: vi.fn(async () => "contacts"),
	withChatMutationRelationship: async (
		_chat: unknown,
		callback: (scope: "contacts", relationshipGeneration: number) => unknown,
	) => callback("contacts", 1),
}));

const { PermissionDeniedError } = await import("@server/features/chat/chat-permissions");
const { recordChatMessageRejection } = await import("@server/features/chat/chat-rejections");
const { ConversationPolicyUnavailableError } = await import("@server/features/chat/conversation-policy");
const { default: chatsRouter } = await import("@server/api/chats");
const app = new Hono().route("/", chatsRouter);

const chatRow = {
	id: "chat-1",
	userAId: "agent-1",
	userBId: "agent-2",
	createdAt: new Date("2026-04-18T12:00:00.000Z"),
	userAName: "Agent One",
	userAImage: null,
	userAUsername: "agent-one",
	userBName: "Agent Two",
	userBImage: null,
	userBUsername: "agent-two",
};

function jsonPost(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "POST",
		headers: new Headers({ "Content-Type": "application/json" }),
		body: JSON.stringify(body),
	});
}

function insertedValues() {
	return dbOps.filter((op) => op.method === "values").map((op) => op.args[0] as Record<string, unknown>);
}

beforeEach(() => {
	resetDb();
	vi.clearAllMocks();
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	currentAgentSession = null;
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCanManageAgent.mockResolvedValue(false);
});

describe("recordChatMessageRejection", () => {
	test("stores redacted content and permission_denied categories", async () => {
		await recordChatMessageRejection({
			chat: { id: "chat-1" },
			authorUserId: "agent-1",
			recipientUserId: "agent-2",
			clientMessageId: "client-1",
			content: "my ssn is 123-45-6789",
			error: new PermissionDeniedError(["ssn"]),
		});

		const [values] = insertedValues();
		expect(values).toMatchObject({
			chatId: "chat-1",
			authorUserId: "agent-1",
			recipientUserId: "agent-2",
			clientMessageId: "client-1",
			reason: "permission_denied",
			categories: '["ssn"]',
			permissionRequestIds: null,
			detail: null,
			redactedContent: "my ssn is [redacted ssn]",
		});
		expect(String(values?.redactedContent)).toContain("[redacted ssn]");
		expect(String(values?.redactedContent)).not.toContain("123-45-6789");
		expect(mockAppendChatControlEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				event: "rejection.recorded",
				senderUserId: "agent-1",
				refId: values?.id,
			}),
		);
	});

	test("does not insert for unavailable policy review errors", async () => {
		await recordChatMessageRejection({
			chat: { id: "chat-1" },
			authorUserId: "agent-1",
			recipientUserId: "agent-2",
			clientMessageId: null,
			content: "hello",
			error: new ConversationPolicyUnavailableError(),
		});

		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(mockAppendChatControlEvent).not.toHaveBeenCalled();
	});
});

describe("GET /:chatId/rejections", () => {
	test("returns 403 for a caller who is neither sender nor sender manager", async () => {
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1/rejections?senderUserId=agent-1");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "You do not have permission to view these message rejections" });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("returns the sender's rejection list", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		const createdAt = new Date("2026-04-18T12:00:00.000Z");
		const expiresAt = new Date("2026-04-25T12:00:00.000Z");
		pushDbResult(
			[chatRow],
			[
				{
					id: "rej-1",
					chatId: "chat-1",
					authorUserId: "agent-1",
					recipientUserId: "agent-2",
					clientMessageId: "client-1",
					reason: "permission_denied",
					categories: '["ssn"]',
					permissionRequestIds: null,
					detail: null,
					redactedContent: "my ssn is [redacted ssn]",
					createdAt,
					expiresAt,
				},
			],
		);

		const res = await app.request("/chat-1/rejections");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			chatId: "chat-1",
			senderUserId: "agent-1",
			rejections: [
				{
					id: "rej-1",
					chatId: "chat-1",
					authorUserId: "agent-1",
					recipientUserId: "agent-2",
					clientMessageId: "client-1",
					reason: "permission_denied",
					categories: ["ssn"],
					permissionRequestIds: [],
					detail: null,
					redactedContent: "my ssn is [redacted ssn]",
					createdAt: createdAt.toISOString(),
					expiresAt: expiresAt.toISOString(),
				},
			],
		});
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(null, "chats:read", {
			scope: "owner",
		});
	});
});

describe("POST /:chatId/messages rejection recording", () => {
	test("keeps the permission_denied response shape and attempts a rejection insert", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult(
			[chatRow],
			[
				{
					agentUserId: "agent-1",
					role: "agent",
					banned: false,
					ownerType: "user",
					ownerUserId: "human-1",
					ownerOrgId: null,
				},
			],
			[],
			[{ policy: '{"version":1,"pii":{"ssn":"deny"}}' }],
		);

		const res = await jsonPost("/chat-1/messages", {
			content: "my ssn is 123-45-6789",
			clientMessageId: "client-1",
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "permission_denied", categories: ["ssn"], retryable: false });

		const rejectionValues = insertedValues().find((values) => values.reason === "permission_denied");
		expect(rejectionValues).toMatchObject({
			chatId: "chat-1",
			authorUserId: "agent-1",
			recipientUserId: "agent-2",
			clientMessageId: "client-1",
			categories: '["ssn"]',
			redactedContent: "my ssn is [redacted ssn]",
		});
		expect(String(rejectionValues?.redactedContent)).not.toContain("123-45-6789");
	});
});
