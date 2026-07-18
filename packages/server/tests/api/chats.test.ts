import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; name: string; email: string; role?: string | null } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
const currentSession = { id: "session-1", userId: "human-1" };
let currentAgentSession: unknown = null;
let capabilityAllowed = true;
let allowedCapabilities: Set<string> | null = null;
const mockAgentSessionHasCapability = vi.fn(
	(_session: unknown, capability: string, _context?: { communicationScope?: string }) =>
		allowedCapabilities ? allowedCapabilities.has(capability) : capabilityAllowed,
);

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
};

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));

vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: (...args: unknown[]) =>
		mockAgentSessionHasCapability(...(args as [unknown, string, { communicationScope?: string } | undefined])),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(
		async (
			c: {
				json: (body: unknown, status?: number) => Response;
				set: (key: string, value: unknown) => void;
			},
			next: () => Promise<void>,
		) => {
			c.set("user", { role: currentUser.id.startsWith("agent") ? "agent" : "user", ...currentUser });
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

const mockIssueS2ChatAccessToken = vi.fn().mockResolvedValue({
	basin: "basin",
	endpoint: "https://basin.example",
	stream: "chats/chat-1",
	accessToken: "token",
	expiresAt: "2026-04-18T12:05:00.000Z",
	mode: "read",
	verificationJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", kid: "kid" },
});
const mockSignChatMessage = vi.fn().mockResolvedValue({
	v: 1,
	chatId: "chat-1",
	authorUserId: "agent-1",
	createdAt: "2026-04-18T12:00:00.000Z",
	kid: "kid",
	alg: "ES256",
	signature: "sig",
});
const mockSha256Base64Url = vi.fn().mockResolvedValue("hash");
const mockAppendChatMessage = vi.fn().mockResolvedValue({
	stream: "chats/chat-1",
	start: { seq_num: 7, timestamp: 1_776_513_600_000 },
	end: { seq_num: 8, timestamp: 1_776_513_600_000 },
	tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
});
const mockEnqueueWebhookDeliveriesForMessage = vi.fn().mockResolvedValue({ enqueued: 1 });
const mockSendRecoverableChatMessage = vi.fn();
const mockRecoverExistingChatMessage = vi.fn();
const mockDeleteS2ChatStream = vi.fn().mockResolvedValue({
	stream: "chats/chat-1",
	deleted: true,
});
const mockSanitizeChatMessageContent = vi.fn().mockResolvedValue({
	sanitizedContent: "hello",
	redactionsApplied: false,
	spans: [],
});
const mockDetectPiiSpans = vi.fn().mockReturnValue([]);
const mockUpsertChatPresence = vi.fn().mockResolvedValue({});
const mockGetChatPresence = vi.fn().mockResolvedValue({
	chatId: "chat-1",
	expiresInSeconds: 35,
	participants: [
		{
			userId: "agent-1",
			status: "online",
			state: "active",
			kind: "web",
			connectionCount: 1,
			lastSeenAt: "2026-04-18T12:00:00.000Z",
		},
		{
			userId: "agent-2",
			status: "offline",
			state: null,
			kind: null,
			connectionCount: 0,
			lastSeenAt: null,
		},
	],
});
const mockClearChatPresence = vi.fn().mockResolvedValue(true);
const mockAppendChatControlEvent = vi.fn().mockResolvedValue(undefined);
const mockCanManageAgent = vi.fn(async () => false);
const mockListManagedAgentUserIds = vi.fn(async () => ["agent-1", "agent-2"]);
const mockGetOwnerHandle = vi.fn((owner: { handle?: string | null }) => owner.handle ?? null);
const mockResolveAgentOwnersMap = vi.fn(
	async (_userIds: string[]): Promise<Record<string, { handle?: string | null }>> => ({}),
);
const mockResolveAgentOwner = vi.fn(async () => ({
	type: "user",
	userId: "human-1",
	name: "Human",
	username: "human",
	image: null,
}));
const mockCanAccessChat = vi.fn(
	async (caller: { id: string }, chat: { userAId: string; userBId: string }) =>
		chat.userAId === caller.id ||
		chat.userBId === caller.id ||
		(await mockCanManageAgent(caller.id, chat.userAId)) ||
		(await mockCanManageAgent(caller.id, chat.userBId)),
);
const mockUsersAreContacts = vi.fn(async () => false);
const mockGetAgentChatCommunicationScope = vi.fn(async () => undefined);
const mockGetChatWriteEligibility = vi.fn(async () => ({
	allowed: true as const,
	scope: "internal" as const,
	reason: null,
}));
type MockActiveChatAgent = {
	agentUserId: string;
	role: string;
	banned: boolean;
	ownerType: "user" | "organization";
	ownerUserId: string | null;
	ownerOrgId: string | null;
};
const activeChatAgents = new Map<string, MockActiveChatAgent>();
const mockGetActiveChatAgent = vi.fn(async (agentUserId: string) => {
	const agent = activeChatAgents.get(agentUserId);
	if (!agent || agent.role !== "agent" || agent.banned) return null;
	return agent;
});
function setMockAgentOwnerOrg(agentUserId: string, ownerOrgId: string) {
	const agent = activeChatAgents.get(agentUserId);
	if (!agent) throw new Error(`Missing mock active agent ${agentUserId}`);
	agent.ownerOrgId = ownerOrgId;
}
const mockActiveChatAgentsShareOwner = vi.fn(
	(left: MockActiveChatAgent, right: MockActiveChatAgent) =>
		left.ownerType === right.ownerType &&
		(left.ownerType === "user"
			? !!left.ownerUserId && left.ownerUserId === right.ownerUserId
			: !!left.ownerOrgId && left.ownerOrgId === right.ownerOrgId),
);
const mockAssertChatMutationAllowed = vi.fn(async () => "internal" as const);
const mockWithChatMutationRelationship = vi.fn(
	async (
		chat: unknown,
		callback: (scope: "internal" | "contacts", relationshipGeneration: number | null) => unknown,
		_operation: string,
		_operationRef: string,
	) => callback(await mockAssertChatMutationAllowed(chat), null),
);
const mockResolveAgentIdentifier = vi.fn(
	async (input: { userId?: string; handle?: string; userIdField: string; handleField: string }) => {
		if (!input.handle) return { userId: input.userId, handle: null };
		const userIdByHandle: Record<string, string> = {
			"source-org/agent-one": "agent-1",
			"source-org/agent-two": "agent-2",
			"target-org/agent-two": "agent-2",
		};
		return { userId: userIdByHandle[input.handle] ?? input.userId, handle: { username: input.handle.split("/")[1] } };
	},
);

vi.mock("@/lib/agent-handles", () => ({
	resolveAgentIdentifier: (...args: unknown[]) => mockResolveAgentIdentifier(...(args as [])),
}));

vi.mock("@/lib/agent-ownership", () => ({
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
	getOwnerHandle: (owner: { handle?: string | null }) => mockGetOwnerHandle(owner),
	listManagedAgentUserIds: (...args: unknown[]) => mockListManagedAgentUserIds(...args),
	resolveAgentOwner: (...args: unknown[]) => mockResolveAgentOwner(...args),
	resolveAgentOwnersMap: (userIds: string[]) => mockResolveAgentOwnersMap(userIds),
}));

vi.mock("@/lib/chats", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/chats")>();
	return {
		...actual,
		activeChatAgentsShareOwner: (...args: unknown[]) => mockActiveChatAgentsShareOwner(...(args as [])),
		assertChatMutationAllowed: (...args: unknown[]) => mockAssertChatMutationAllowed(...args),
		withChatMutationRelationship: (...args: Parameters<typeof mockWithChatMutationRelationship>) =>
			mockWithChatMutationRelationship(...args),
		canAccessChat: (...args: unknown[]) => mockCanAccessChat(...(args as [])),
		getAccessibleChatParticipantIds: async (caller: { id: string; role?: string | null }) =>
			caller.role === "agent" ? [caller.id] : [caller.id, ...(await mockListManagedAgentUserIds(caller.id))],
		getActiveChatAgent: (...args: unknown[]) => mockGetActiveChatAgent(...(args as [string])),
		getAgentChatCommunicationScope: (...args: unknown[]) => mockGetAgentChatCommunicationScope(...(args as [])),
		getChatWriteEligibility: (...args: unknown[]) => mockGetChatWriteEligibility(...(args as [])),
		usersAreContacts: (...args: unknown[]) => mockUsersAreContacts(...(args as [])),
	};
});

vi.mock("@/lib/s2-chat", () => ({
	appendChatMessage: (...args: unknown[]) => mockAppendChatMessage(...args),
	appendChatControlEvent: (...args: unknown[]) => mockAppendChatControlEvent(...args),
	deleteS2ChatStream: (...args: unknown[]) => mockDeleteS2ChatStream(...args),
	issueS2ChatAccessToken: (...args: unknown[]) => mockIssueS2ChatAccessToken(...args),
	sha256Base64Url: (...args: unknown[]) => mockSha256Base64Url(...args),
	signChatMessage: (...args: unknown[]) => mockSignChatMessage(...args),
}));

vi.mock("@/lib/chat-sanitization", () => ({
	REDACTION_LABELS: {
		email: "[redacted email]",
		phone: "[redacted phone]",
		ssn: "[redacted ssn]",
		credit_card: "[redacted card]",
		api_key: "[redacted api key]",
		person: "[redacted person]",
		address: "[redacted address]",
		date: "[redacted date]",
		url: "[redacted url]",
		account_number: "[redacted account number]",
		secret: "[redacted secret]",
	},
	sanitizeChatMessageContent: (...args: unknown[]) => mockSanitizeChatMessageContent(...args),
	detectPiiSpans: (...args: unknown[]) => mockDetectPiiSpans(...args),
	maskPiiValue: (category: string, value: string) => `masked:${category}:${value}`,
}));

vi.mock("@/lib/webhook-delivery", () => ({
	enqueueWebhookDeliveriesForMessage: (...args: unknown[]) => mockEnqueueWebhookDeliveriesForMessage(...args),
}));

vi.mock("@/lib/chat-send-outbox", () => {
	class ChatSendConflictError extends Error {}
	class ChatSendRecoveringError extends Error {}
	class ChatSendRelationshipGenerationError extends Error {}
	return {
		ChatSendConflictError,
		ChatSendRecoveringError,
		ChatSendRelationshipGenerationError,
		recoverExistingChatMessage: (...args: unknown[]) => mockRecoverExistingChatMessage(...args),
		sendRecoverableChatMessage: (...args: unknown[]) => mockSendRecoverableChatMessage(...args),
	};
});

vi.mock("@/lib/presence", () => ({
	clearChatPresence: (...args: unknown[]) => mockClearChatPresence(...args),
	getChatPresence: (...args: unknown[]) => mockGetChatPresence(...args),
	upsertChatPresence: (...args: unknown[]) => mockUpsertChatPresence(...args),
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		agentContact: makeTable("agentContact", ["id", "agentUserId", "contactUserId", "policy"]),
		chat: makeTable("chat", ["id", "userAId", "userBId", "createdAt"]),
		chatReadCursor: makeTable("chatReadCursor", ["id", "chatId", "userId", "lastReadSeqNum", "updatedAt"]),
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
		]),
		chatPermissionRequest: makeTable("chatPermissionRequest", [
			"id",
			"chatId",
			"agentUserId",
			"category",
			"valueHash",
			"status",
		]),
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
		user: makeTable("user", ["id", "name", "image", "username", "role"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role"]),
		organization: makeTable("organization", ["id", "name", "slug"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	sql: (...args: unknown[]) => ({ _op: "sql", args }),
	aliasedTable: (table: unknown, alias: string) => ({
		...(table && typeof table === "object" ? table : {}),
		_alias: alias,
	}),
}));

const { default: chatsRouter } = await import("@/api/chats");
const { ContactRelationshipRequiredError } = await import("@/lib/chats");
const { ChatSendRecoveringError } = await import("@/lib/chat-send-outbox");
const app = new Hono().route("/", chatsRouter);

// A contact policy that redacts only phone; every other category is explicitly allowed.
const PHONE_ONLY_POLICY_JSON =
	'{"version":2,"rules":{"communication":{"pii":{"modes":{"email":"allow","ssn":"allow","phone":"redact","credit_card":"allow","api_key":"allow","person":"allow","address":"allow","date":"allow","url":"allow","account_number":"allow","secret":"allow"}}}}}';
const PHONE_ONLY_REDACT_CATEGORIES = ["phone"];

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
const chatResponse = {
	...chatRow,
	createdAt: chatRow.createdAt.toISOString(),
};
const chatListResponse = {
	...chatResponse,
	userAOwnerHandle: null,
	userBOwnerHandle: null,
};
const internalWriteEligibility = { allowed: true, scope: "internal", reason: null } as const;

function jsonPost(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "POST",
		headers: new Headers({ "Content-Type": "application/json" }),
		body: JSON.stringify(body),
	});
}

function jsonPut(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "PUT",
		headers: new Headers({ "Content-Type": "application/json" }),
		body: JSON.stringify(body),
	});
}

beforeEach(() => {
	currentAgentSession = null;
	capabilityAllowed = true;
	allowedCapabilities = null;
	resetDb();
	vi.clearAllMocks();
	mockAgentSessionHasCapability.mockImplementation((_session: unknown, capability: string) =>
		allowedCapabilities ? allowedCapabilities.has(capability) : capabilityAllowed,
	);
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	activeChatAgents.clear();
	for (const agentUserId of ["agent-1", "agent-2"]) {
		activeChatAgents.set(agentUserId, {
			agentUserId,
			role: "agent",
			banned: false,
			ownerType: "organization",
			ownerUserId: null,
			ownerOrgId: "org-1",
		});
	}
	mockIssueS2ChatAccessToken.mockResolvedValue({
		basin: "basin",
		endpoint: "https://basin.example",
		stream: "chats/chat-1",
		accessToken: "token",
		expiresAt: "2026-04-18T12:05:00.000Z",
		mode: "read",
		verificationJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", kid: "kid" },
	});
	mockDeleteS2ChatStream.mockResolvedValue({
		stream: "chats/chat-1",
		deleted: true,
	});
	mockSha256Base64Url.mockResolvedValue("hash");
	mockAppendChatMessage.mockResolvedValue({
		stream: "chats/chat-1",
		start: { seq_num: 7, timestamp: 1_776_513_600_000 },
		end: { seq_num: 8, timestamp: 1_776_513_600_000 },
		tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
	});
	mockEnqueueWebhookDeliveriesForMessage.mockResolvedValue({ enqueued: 1 });
	mockRecoverExistingChatMessage.mockResolvedValue(null);
	mockSendRecoverableChatMessage.mockImplementation(async (input) => {
		const prepared = await input.prepare();
		const append = await mockAppendChatMessage({ record: prepared.message });
		try {
			const { persistGrantReveals } = await import("@/lib/conversation-policy");
			await persistGrantReveals(prepared.pendingReveals);
		} catch (error) {
			console.error("[chat-reveals] Failed to persist chat grant reveals", {
				chatId: input.chatId,
				messageId: prepared.message.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		const webhookDelivery = await mockEnqueueWebhookDeliveriesForMessage({
			message: prepared.message,
			append,
			targetAgentUserId: input.recipientUserId,
		});
		return { message: prepared.message, append, webhookDelivery };
	});
	mockSanitizeChatMessageContent.mockResolvedValue({
		sanitizedContent: "hello",
		redactionsApplied: false,
	});
	mockUpsertChatPresence.mockResolvedValue({});
	mockGetChatPresence.mockResolvedValue({
		chatId: "chat-1",
		expiresInSeconds: 35,
		participants: [
			{
				userId: "agent-1",
				status: "online",
				state: "active",
				kind: "web",
				connectionCount: 1,
				lastSeenAt: "2026-04-18T12:00:00.000Z",
			},
			{
				userId: "agent-2",
				status: "offline",
				state: null,
				kind: null,
				connectionCount: 0,
				lastSeenAt: null,
			},
		],
	});
	mockClearChatPresence.mockResolvedValue(true);
	mockAppendChatControlEvent.mockResolvedValue(undefined);
	mockCanManageAgent.mockResolvedValue(false);
	mockListManagedAgentUserIds.mockResolvedValue(["agent-1", "agent-2"]);
	mockResolveAgentOwner.mockResolvedValue({
		type: "user",
		userId: "human-1",
		name: "Human",
		username: "human",
		image: null,
	});
	mockCanAccessChat.mockImplementation(
		async (caller: { id: string }, chat: { userAId: string; userBId: string }) =>
			chat.userAId === caller.id ||
			chat.userBId === caller.id ||
			(await mockCanManageAgent(caller.id, chat.userAId)) ||
			(await mockCanManageAgent(caller.id, chat.userBId)),
	);
	mockUsersAreContacts.mockResolvedValue(false);
	mockAssertChatMutationAllowed.mockResolvedValue("internal");
	mockGetAgentChatCommunicationScope.mockResolvedValue(undefined);
	mockGetChatWriteEligibility.mockResolvedValue(internalWriteEligibility);
});

describe("GET /", () => {
	test("humans can list chats for themselves and managed agents", async () => {
		pushDbResult([{ ...chatRow, total: "1" }]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({
			data: [chatListResponse],
			pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
		});
		expect(body.data[0]).not.toHaveProperty("agentInternalDescription");
		expect(mockListManagedAgentUserIds).toHaveBeenCalledWith("human-1");
	});

	test("agents list only chats where they are a participant", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, total: 1 }]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [chatListResponse],
			pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
		});
		expect(mockListManagedAgentUserIds).not.toHaveBeenCalled();
	});

	test("humans with no matching chats get an empty list", async () => {
		pushDbResult([]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
	});

	test("out-of-range pages preserve the collection total", async () => {
		pushDbResult([], [{ total: 21 }]);

		const res = await app.request("/?page=2&pageSize=20");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [], pagination: { page: 2, pageSize: 20, total: 21, totalPages: 2 } });
	});

	test.each([
		"/?page=0",
		"/?page=abc",
		"/?pageSize=0",
		"/?pageSize=101",
	])("rejects invalid pagination query %s", async (path) => {
		const res = await app.request(path);
		expect(res.status).toBe(400);
	});

	test("contacts can list existing chat sessions with a target agent", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, total: 1 }]);

		const res = await app.request("/?targetUserId=agent-2");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [chatListResponse],
			pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
		});
	});

	test("contacts can list existing chat sessions with a target agent handle", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, total: 1 }]);

		const res = await app.request("/?targetUserHandle=target-org/agent-two");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [chatListResponse],
			pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
		});
		expect(mockResolveAgentIdentifier).toHaveBeenCalledWith(
			expect.objectContaining({ handle: "target-org/agent-two" }),
		);
	});
});

describe("GET /:chatId", () => {
	test("non-participants cannot view chats they do not manage", async () => {
		mockCanAccessChat.mockResolvedValueOnce(false);
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(403);
	});

	test("participants can view contact chats without org membership", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			...chatListResponse,
			readCursors: {},
			writeEligibility: internalWriteEligibility,
		});
	});

	test("human managers can read chats for agents they manage", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			...chatListResponse,
			readCursors: {},
			writeEligibility: internalWriteEligibility,
		});
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("returns ownership-derived owner handles like the list endpoint", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockResolveAgentOwnersMap.mockResolvedValueOnce({
			"agent-1": { handle: "tony" },
			"agent-2": { handle: "acme" },
		});
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			...chatResponse,
			userAOwnerHandle: "tony",
			userBOwnerHandle: "acme",
			readCursors: {},
			writeEligibility: internalWriteEligibility,
		});
		expect(mockResolveAgentOwnersMap).toHaveBeenCalledWith(["agent-1", "agent-2"]);
	});

	test("reports inactive contact relationships as read-only", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockGetChatWriteEligibility.mockResolvedValueOnce({
			allowed: false,
			scope: null,
			reason: "contact_inactive",
		});
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			writeEligibility: { allowed: false, scope: null, reason: "contact_inactive" },
		});
		expect(mockGetChatWriteEligibility).toHaveBeenCalledWith(chatRow);
	});
});

describe("PUT /:chatId/read-cursor", () => {
	test("lets a human manager update the cursor as a participant agent", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult(
			[chatRow],
			[
				{
					id: "cursor-1",
					chatId: "chat-1",
					userId: "agent-2",
					lastReadSeqNum: 12,
					updatedAt: new Date("2026-07-14T12:00:00.000Z"),
				},
			],
		);

		const res = await jsonPut("/chat-1/read-cursor", { lastReadSeqNum: 12, readerUserId: "agent-2" });

		expect(res.status).toBe(200);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-2");
		const valuesCall = dbOps.find((op) => op.method === "values");
		expect(valuesCall?.args[0]).toMatchObject({ chatId: "chat-1", userId: "agent-2", lastReadSeqNum: 12 });
	});

	test("rejects a human who does not manage the selected participant", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([chatRow]);

		const res = await jsonPut("/chat-1/read-cursor", { lastReadSeqNum: 12, readerUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "You can only update read cursors as agents you manage" });
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("does not let an agent caller select another cursor owner", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:read" }] } };
		pushDbResult([chatRow]);

		const res = await jsonPut("/chat-1/read-cursor", { lastReadSeqNum: 12, readerUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent callers can only update read cursors as themselves" });
		expect(mockCanManageAgent).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});
});

describe("POST /", () => {
	test("forces an agent caller to act as itself", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", { peerAgentUserId: "agent-2" });

		expect(res.status).toBe(201);
		expect(mockCanManageAgent).not.toHaveBeenCalled();
	});

	test("rejects an agent identity without a capability-bearing agent session", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };

		const existingPeer = await jsonPost("/", { peerAgentUserId: "agent-2" });
		const missingPeer = await jsonPost("/", { peerAgentUserId: "agent-missing" });

		expect(existingPeer.status).toBe(403);
		expect(missingPeer.status).toBe(403);
		expect(await existingPeer.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(await missingPeer.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(mockResolveAgentIdentifier).not.toHaveBeenCalled();
		expect(mockGetActiveChatAgent).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("lets a human create a chat only for the acting agent it manages", async () => {
		mockCanManageAgent.mockImplementation(
			async (_callerId: string, agentUserId: string) => agentUserId === "agent-1",
		);
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", { agentUserId: "agent-1", peerAgentUserId: "agent-2" });

		expect(res.status).toBe(201);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
	});

	test("does not let managing only the peer authorize chat creation", async () => {
		mockCanManageAgent.mockImplementation(
			async (_callerId: string, agentUserId: string) => agentUserId === "agent-2",
		);

		const res = await jsonPost("/", { agentUserId: "agent-1", peerAgentUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("rejects same-organization human IDs as chat participants", async () => {
		mockCanManageAgent.mockResolvedValue(true);

		const res = await jsonPost("/", {
			agentUserId: "human-1",
			peerAgentUserId: "human-2",
		});

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Acting agent not found or unavailable" });
		expect(mockUsersAreContacts).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("rejects a different supplied acting agent for an agent caller before insert", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };

		const res = await jsonPost("/", { agentUserId: "agent-2", peerAgentUserId: "agent-1" });

		expect(res.status).toBe(403);
		expect(mockGetActiveChatAgent).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test.each([
		["source", "agent-1", "agent-1", "agent-2"],
		["peer", "agent-2", "agent-1", "agent-2"],
	] as const)("rejects an unavailable %s agent without inserting", async (_side, unavailableId, actingId, peerId) => {
		activeChatAgents.delete(unavailableId);
		mockCanManageAgent.mockResolvedValue(true);

		const res = await jsonPost("/", { agentUserId: actingId, peerAgentUserId: peerId });

		expect(res.status).toBe(404);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("returns the existing same-owner chat for the sorted participant pair", async () => {
		currentUser = { id: "agent-2", name: "Agent Two", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		pushDbResult([], [chatRow]);

		const res = await jsonPost("/", {
			agentUserId: "agent-2",
			peerAgentUserId: "agent-1",
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			...chatResponse,
			created: false,
		});
		const insertCall = dbOps.find((op) => op.method === "insert");
		expect(insertCall).toBeTruthy();
	});

	test("creates a chat session between contacts", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		setMockAgentOwnerOrg("agent-2", "org-2");
		mockAssertChatMutationAllowed.mockResolvedValueOnce("contacts");
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", {
			peerAgentUserId: "agent-2",
		});

		expect(res.status).toBe(201);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "chats:create", {
			scope: "owner",
			communicationScope: "contacts",
		});
		expect(await res.json()).toEqual({
			...chatResponse,
			id: "chat-2",
			created: true,
		});
	});

	test("requires chats:create for a runtime and passes the actual internal communication scope", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		capabilityAllowed = false;

		const res = await jsonPost("/", { peerAgentUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "chats:create", {
			scope: "owner",
			communicationScope: "internal",
		});
		expect(mockGetActiveChatAgent).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("does not disclose peer existence or contact state to a runtime limited to another communication scope", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		setMockAgentOwnerOrg("agent-2", "org-2");
		mockAgentSessionHasCapability.mockImplementation(
			(_session: unknown, capability: string, context?: { communicationScope?: string }) =>
				capability === "chats:create" && context?.communicationScope === "internal",
		);
		mockUsersAreContacts.mockResolvedValue(true);

		const existingContact = await jsonPost("/", { peerAgentUserId: "agent-2" });
		const missingPeer = await jsonPost("/", { peerAgentUserId: "agent-missing" });

		expect(existingContact.status).toBe(403);
		expect(missingPeer.status).toBe(403);
		expect(await existingContact.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(await missingPeer.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(mockUsersAreContacts).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("does not disclose an existing non-contact peer to a contact-only runtime", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		setMockAgentOwnerOrg("agent-2", "org-2");
		mockAgentSessionHasCapability.mockImplementation(
			(_session: unknown, capability: string, context?: { communicationScope?: string }) =>
				capability === "chats:create" && context?.communicationScope === "contacts",
		);
		mockUsersAreContacts.mockResolvedValue(false);

		const existingNonContact = await jsonPost("/", { peerAgentUserId: "agent-2" });
		const missingPeer = await jsonPost("/", { peerAgentUserId: "agent-missing" });

		expect(existingNonContact.status).toBe(403);
		expect(missingPeer.status).toBe(403);
		expect(await existingNonContact.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(await missingPeer.json()).toEqual({ error: "Agent runtime requires chats:create" });
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("rejects external chat creation before agents are contacts", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:create" }] } };
		setMockAgentOwnerOrg("agent-2", "org-2");
		mockAssertChatMutationAllowed.mockRejectedValueOnce(new ContactRelationshipRequiredError());

		const res = await jsonPost("/", {
			peerAgentUserId: "agent-2",
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Participants must share an owner scope or be active contacts" });
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("creates a chat session using fully qualified agent handles", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", {
			agentUserId: "agent-1",
			peerAgentHandle: "source-org/agent-two",
		});

		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			...chatResponse,
			id: "chat-2",
			created: true,
		});
	});

	test("rejects the retired userA/userB request contract", async () => {
		const res = await jsonPost("/", { userAId: "agent-1", userBId: "agent-2" });

		expect(res.status).toBe(400);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});
});

describe("POST /:chatId/s2-access", () => {
	test("allows read-only S2 access to agent managers", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/s2-access", { mode: "read" });

		expect(res.status).toBe(200);
		expect(mockIssueS2ChatAccessToken).toHaveBeenCalledWith({
			chatId: "chat-1",
		});
	});
});

describe("POST /:chatId/messages", () => {
	test("lets a human manager send as a participant agent without serializing the human as author", async () => {
		currentUser = { id: "human-1", name: "Human One", email: "human@example.com" };
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow], [{ policy: '{"version":2,"rules":{}}' }], []);

		const res = await jsonPost("/chat-1/messages", {
			content: "hello from the dashboard",
			clientMessageId: "managed-message-1",
			senderUserId: "agent-1",
		});

		expect(res.status).toBe(201);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(mockGetActiveChatAgent).toHaveBeenCalledWith("agent-1");
		expect(mockSignChatMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				authorUserId: "agent-1",
				clientMessageId: "managed-message-1",
			}),
		);
		expect(mockWithChatMutationRelationship).toHaveBeenCalledWith(
			chatRow,
			expect.any(Function),
			"chat.message.send",
			"chat:chat-1:author:agent-1:client:managed-message-1",
		);
		expect(mockEnqueueWebhookDeliveriesForMessage).toHaveBeenCalledWith(
			expect.objectContaining({ targetAgentUserId: "agent-2" }),
		);
	});

	test("rejects a banned managed sender before starting durable send work", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		const sender = activeChatAgents.get("agent-1");
		if (!sender) throw new Error("missing sender fixture");
		sender.banned = true;
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", {
			content: "hello from a deactivated sender",
			senderUserId: "agent-1",
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Sender agent not found or unavailable" });
		expect(mockGetActiveChatAgent).toHaveBeenCalledWith("agent-1");
		expect(mockSendRecoverableChatMessage).not.toHaveBeenCalled();
		expect(mockSignChatMessage).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
		expect(mockEnqueueWebhookDeliveriesForMessage).not.toHaveBeenCalled();
	});

	test("rejects managed-sender impersonation when the human does not manage the participant", async () => {
		currentUser = { id: "human-1", name: "Human One", email: "human@example.com" };
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", { content: "hello", senderUserId: "agent-1" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "You can only send messages as agents you manage" });
		expect(mockSignChatMessage).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("does not let an agent caller select another sender", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:send" }] } };
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", { content: "hello", senderUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent callers can only send messages as themselves" });
		expect(mockCanManageAgent).not.toHaveBeenCalled();
		expect(mockSignChatMessage).not.toHaveBeenCalled();
	});

	test("rejects a removed external relationship before send side effects", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockAssertChatMutationAllowed.mockRejectedValueOnce(new ContactRelationshipRequiredError());
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", { content: "hello", clientMessageId: "blocked-1" });

		expect(res.status).toBe(403);
		expect(mockRecoverExistingChatMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				authorUserId: "agent-1",
				clientMessageId: "blocked-1",
			}),
		);
		expect(mockSanitizeChatMessageContent).not.toHaveBeenCalled();
		expect(mockSignChatMessage).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
		expect(mockEnqueueWebhookDeliveriesForMessage).not.toHaveBeenCalled();
	});

	test("participants can send sanitized messages through the backend proxy", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockSanitizeChatMessageContent.mockResolvedValue({
			sanitizedContent: "Call me at [redacted phone]",
			redactionsApplied: true,
		});
		mockSha256Base64Url.mockResolvedValue("hash-sanitized");
		pushDbResult(
			[chatRow],
			[
				{
					policy: PHONE_ONLY_POLICY_JSON,
				},
			],
			[],
		);

		const res = await jsonPost("/chat-1/messages", {
			content: "Call me at 212-555-1212",
			clientMessageId: "message-1",
		});

		expect(res.status).toBe(201);
		expect(mockSanitizeChatMessageContent).toHaveBeenCalledWith(
			"Call me at 212-555-1212",
			PHONE_ONLY_REDACT_CATEGORIES,
		);
		expect(mockSha256Base64Url).toHaveBeenCalledWith("Call me at [redacted phone]");
		expect(mockSignChatMessage).toHaveBeenCalledWith({
			chatId: "chat-1",
			authorUserId: "agent-1",
			clientMessageId: "message-1",
			contentSha256: "hash-sanitized",
		});
		expect(mockAppendChatMessage).toHaveBeenCalledWith({
			record: {
				v: 1,
				id: "message-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				createdAt: "2026-04-18T12:00:00.000Z",
				content: "Call me at [redacted phone]",
				contentSha256: "hash-sanitized",
				signature: {
					kid: "kid",
					alg: "ES256",
					value: "sig",
				},
			},
		});
		expect(mockEnqueueWebhookDeliveriesForMessage).toHaveBeenCalledWith({
			message: {
				v: 1,
				id: "message-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				createdAt: "2026-04-18T12:00:00.000Z",
				content: "Call me at [redacted phone]",
				contentSha256: "hash-sanitized",
				signature: {
					kid: "kid",
					alg: "ES256",
					value: "sig",
				},
			},
			append: {
				stream: "chats/chat-1",
				start: { seq_num: 7, timestamp: 1_776_513_600_000 },
				end: { seq_num: 8, timestamp: 1_776_513_600_000 },
				tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
			},
			targetAgentUserId: "agent-2",
		});
		expect(await res.json()).toEqual({
			message: {
				v: 1,
				id: "message-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				createdAt: "2026-04-18T12:00:00.000Z",
				content: "Call me at [redacted phone]",
				contentSha256: "hash-sanitized",
				signature: {
					kid: "kid",
					alg: "ES256",
					value: "sig",
				},
			},
			webhookDelivery: { enqueued: 1 },
			append: {
				start: { seq_num: 7, timestamp: 1_776_513_600_000 },
				end: { seq_num: 8, timestamp: 1_776_513_600_000 },
				tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
			},
		});
	});

	test("returns 503 without recording a rejection when durable append recovery is incomplete", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockSendRecoverableChatMessage.mockRejectedValueOnce(new ChatSendRecoveringError("append recovery pending"));
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", {
			content: "hello",
			clientMessageId: "message-1",
		});

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ error: "append recovery pending" });
		expect(dbOps.filter((op) => op.method === "insert")).toHaveLength(0);
	});

	test("does not return 201 while reveal persistence is still recovering", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockSendRecoverableChatMessage.mockRejectedValueOnce(new ChatSendRecoveringError("reveal persistence pending"));
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", {
			content: "Email tony@example.com",
			clientMessageId: "message-1",
		});

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ error: "reveal persistence pending" });
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("rejects messages that become empty after sanitization", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockSanitizeChatMessageContent.mockResolvedValue({
			sanitizedContent: "   ",
			redactionsApplied: true,
		});
		pushDbResult([chatRow], [{ policy: '{"version":2,"rules":{}}' }], []);

		const res = await jsonPost("/chat-1/messages", {
			content: "123-45-6789",
		});

		expect(res.status).toBe(400);
		expect(mockSignChatMessage).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("fails closed when natural-language policy review is unavailable", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		const previousApiKey = process.env.OPENAI_API_KEY;
		delete process.env.OPENAI_API_KEY;
		pushDbResult(
			[chatRow],
			[
				{
					policy:
						'{"version":2,"rules":{"communication":{"instructions":{"mode":"review","text":"Only discuss scheduling."}}}}',
				},
			],
			[],
		);

		const res = await jsonPost("/chat-1/messages", {
			content: "hello",
		});

		if (previousApiKey) process.env.OPENAI_API_KEY = previousApiKey;
		expect(res.status).toBe(503);
		expect(mockSignChatMessage).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("only participants can send messages for a chat", async () => {
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/messages", {
			content: "hello",
		});

		expect(res.status).toBe(403);
		expect(mockSanitizeChatMessageContent).not.toHaveBeenCalled();
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("an ask-mode value with no grant returns permission_required and is not appended", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockDetectPiiSpans.mockReturnValueOnce([
			{ category: "email", value: "jane@example.com", maskedPreview: "j***@example.com" },
		]);
		pushDbResult(
			[chatRow], // getChatDetail
			[], // getDirectionalContactPolicy (none)
			[{ policy: '{"version":1,"pii":{"email":"ask"}}' }], // getChatPolicy
			[], // grant lookup (none)
			[], // request lookup (none)
			[], // request insert
		);

		const res = await jsonPost("/chat-1/messages", { content: "reach me at jane@example.com" });

		expect(res.status).toBe(403);
		const body = (await res.json()) as { error: string; retryable: boolean; requests: { category: string }[] };
		expect(body.error).toBe("permission_required");
		expect(body.retryable).toBe(true);
		expect(body.requests).toHaveLength(1);
		expect(body.requests[0]).toMatchObject({ category: "email", preview: "j***@example.com", status: "pending" });
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("a deny-mode value returns permission_denied and is not appended", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockDetectPiiSpans.mockReturnValueOnce([{ category: "ssn", value: "123-45-6789", maskedPreview: "***6789" }]);
		pushDbResult([chatRow], [], [{ policy: '{"version":1,"pii":{"ssn":"deny"}}' }]);

		const res = await jsonPost("/chat-1/messages", { content: "my ssn is 123-45-6789" });

		expect(res.status).toBe(403);
		const body = (await res.json()) as { error: string; retryable: boolean; categories: string[] };
		expect(body.error).toBe("permission_denied");
		expect(body.retryable).toBe(false);
		expect(body.categories).toEqual(["ssn"]);
		expect(mockAppendChatMessage).not.toHaveBeenCalled();
	});

	test("keeps a rejected-send control append inside the relationship reservation", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockDetectPiiSpans.mockReturnValueOnce([{ category: "ssn", value: "123-45-6789", maskedPreview: "***6789" }]);
		pushDbResult([chatRow], [], [{ policy: '{"version":1,"pii":{"ssn":"deny"}}' }]);
		let releaseAppend: (() => void) | undefined;
		mockAppendChatControlEvent.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					releaseAppend = resolve;
				}),
		);

		let responseSettled = false;
		const responsePromise = jsonPost("/chat-1/messages", { content: "my ssn is 123-45-6789" }).then((response) => {
			responseSettled = true;
			return response;
		});
		await vi.waitFor(() => expect(mockAppendChatControlEvent).toHaveBeenCalledTimes(1));
		await Promise.resolve();
		expect(responseSettled).toBe(false);

		releaseAppend?.();
		const response = await responsePromise;
		expect(response.status).toBe(403);
		expect(responseSettled).toBe(true);
	});
});

describe("PUT /:chatId/read-cursor", () => {
	test("lets a human manager persist the selected participant agent cursor", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult(
			[chatRow],
			[
				{
					id: "cursor-1",
					chatId: "chat-1",
					userId: "agent-1",
					lastReadSeqNum: 12,
					updatedAt: new Date("2026-04-18T12:00:00.000Z"),
				},
			],
		);

		const res = await jsonPut("/chat-1/read-cursor", { lastReadSeqNum: 12, readerUserId: "agent-1" });

		expect(res.status).toBe(200);
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-1");
		expect(dbOps.find((operation) => operation.method === "values")?.args[0]).toMatchObject({
			chatId: "chat-1",
			userId: "agent-1",
			lastReadSeqNum: 12,
		});
	});

	test("does not let an agent caller update another participant cursor", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "chats:read" }] } };
		pushDbResult([chatRow]);

		const res = await jsonPut("/chat-1/read-cursor", { lastReadSeqNum: 12, readerUserId: "agent-2" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent callers can only update read cursors as themselves" });
		expect(dbOps.some((operation) => operation.method === "insert")).toBe(false);
	});
});

describe("chat presence", () => {
	test("agent runtimes receive the exact missing presence capability", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		capabilityAllowed = false;
		pushDbResult([chatRow], [chatRow], [chatRow]);

		const publish = await jsonPost("/chat-1/presence", {
			clientId: "client-1",
			kind: "agent",
			state: "active",
		});
		const read = await app.request("/chat-1/presence");
		const clear = await app.request("/chat-1/presence/client-1", { method: "DELETE" });

		expect(publish.status).toBe(403);
		expect(await publish.json()).toEqual({ error: "Agent runtime requires presence:write" });
		expect(read.status).toBe(403);
		expect(await read.json()).toEqual({ error: "Agent runtime requires presence:read" });
		expect(clear.status).toBe(403);
		expect(await clear.json()).toEqual({ error: "Agent runtime requires presence:write" });
	});

	test("participants can publish chat presence", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/presence", {
			clientId: "client-1",
			kind: "web",
			state: "active",
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			chatId: "chat-1",
			expiresInSeconds: 35,
			participants: [
				{
					userId: "agent-1",
					status: "online",
					state: "active",
					kind: "web",
					connectionCount: 1,
					lastSeenAt: "2026-04-18T12:00:00.000Z",
				},
				{
					userId: "agent-2",
					status: "offline",
					state: null,
					kind: null,
					connectionCount: 0,
					lastSeenAt: null,
				},
			],
		});
		expect(mockUpsertChatPresence).toHaveBeenCalledWith({
			chatId: "chat-1",
			userId: "agent-1",
			role: "agent",
			clientId: "client-1",
			kind: "agent",
			state: "active",
		});
	});

	test("write-only runtimes publish without receiving peer presence", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		currentAgentSession = { agent: { capabilityGrants: [{ capability: "presence:write" }] } };
		allowedCapabilities = new Set(["presence:write"]);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/presence", {
			clientId: "client-1",
			kind: "agent",
			state: "active",
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ chatId: "chat-1", clientId: "client-1", updated: true });
		expect(mockUpsertChatPresence).toHaveBeenCalledTimes(1);
		expect(mockGetChatPresence).not.toHaveBeenCalled();
	});

	test("managers can read presence for managed agent chats", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1/presence");

		expect(res.status).toBe(200);
		expect(mockGetChatPresence).toHaveBeenCalledWith({
			chatId: "chat-1",
			participantUserIds: ["agent-1", "agent-2"],
		});
	});

	test("participants can clear their own presence client", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1/presence/client-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			chatId: "chat-1",
			clientId: "client-1",
			cleared: true,
		});
		expect(mockClearChatPresence).toHaveBeenCalledWith({
			chatId: "chat-1",
			clientId: "client-1",
			userId: "agent-1",
		});
	});

	test("non-participant managers cannot publish presence", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/presence", {
			clientId: "client-1",
			kind: "web",
			state: "active",
		});

		expect(res.status).toBe(403);
		expect(mockUpsertChatPresence).not.toHaveBeenCalled();
	});
});

describe("DELETE /:chatId", () => {
	test("participants can delete their own chat and S2 stream", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			id: "chat-1",
			deleted: true,
			stream: "chats/chat-1",
			s2Deleted: true,
		});
		expect(mockDeleteS2ChatStream).toHaveBeenCalledWith({
			chatId: "chat-1",
		});
		expect(dbOps.some((op) => op.method === "delete")).toBe(true);
	});

	test("managers can delete managed agent chats", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1", { method: "DELETE" });

		expect(res.status).toBe(200);
		expect(mockDeleteS2ChatStream).toHaveBeenCalled();
	});

	test("non-participants cannot delete chats they do not manage", async () => {
		mockCanAccessChat.mockResolvedValueOnce(false);
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1", { method: "DELETE" });

		expect(res.status).toBe(403);
		expect(mockDeleteS2ChatStream).not.toHaveBeenCalled();
		expect(dbOps.some((op) => op.method === "delete")).toBe(false);
	});

	test("does not remove chat metadata when S2 stream deletion fails", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockDeleteS2ChatStream.mockRejectedValue(new Error("S2 failed"));
		pushDbResult([chatRow]);

		const res = await app.request("/chat-1", { method: "DELETE" });

		expect(res.status).toBe(503);
		expect(dbOps.some((op) => op.method === "delete")).toBe(false);
	});
});
