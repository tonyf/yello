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

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;
let dbOps: { method: string; args: unknown[] }[] = [];
let dbUpdateError: Error | null = null;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function resetDb() {
	dbResults = [];
	dbResultIndex = 0;
	dbOps = [];
	dbUpdateError = null;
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
		if (dbUpdateError) {
			const error = dbUpdateError;
			dbUpdateError = null;
			return {
				set: (...setArgs: unknown[]) => {
					dbOps.push({ method: "set", args: setArgs });
					return {
						where: (...whereArgs: unknown[]) => {
							dbOps.push({ method: "where", args: whereArgs });
							return Promise.reject(error);
						},
					};
				},
			};
		}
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
	agentSessionHasCapability: vi.fn((_session: unknown, capability: string) =>
		allowedCapabilities ? allowedCapabilities.has(capability) : capabilityAllowed,
	),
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
const mockUsersShareOwnerScope = vi.fn(async () => true);
const mockUsersAreContacts = vi.fn(async () => false);
const mockGetChatCommunicationScope = vi.fn(async () => "internal");
const mockGetAgentChatCommunicationScope = vi.fn(async () => undefined);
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
		canAccessChat: (...args: unknown[]) => mockCanAccessChat(...(args as [])),
		getAccessibleChatParticipantIds: async (caller: { id: string; role?: string | null }) =>
			caller.role === "agent" ? [caller.id] : [caller.id, ...(await mockListManagedAgentUserIds(caller.id))],
		getAgentChatCommunicationScope: (...args: unknown[]) => mockGetAgentChatCommunicationScope(...(args as [])),
		getChatCommunicationScope: (...args: unknown[]) => mockGetChatCommunicationScope(...(args as [])),
		usersAreContacts: (...args: unknown[]) => mockUsersAreContacts(...(args as [])),
		usersShareOwnerScope: (...args: unknown[]) => mockUsersShareOwnerScope(...(args as [])),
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
const { hashShareValueForCategory } = await import("@/lib/chat-permissions");
const { resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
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

function jsonPost(path: string, body: Record<string, unknown>) {
	return app.request(path, {
		method: "POST",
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
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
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
	mockUsersShareOwnerScope.mockResolvedValue(true);
	mockUsersAreContacts.mockResolvedValue(false);
	mockGetChatCommunicationScope.mockResolvedValue("internal");
	mockGetAgentChatCommunicationScope.mockResolvedValue(undefined);
});

describe("GET /", () => {
	test("humans can list chats for themselves and managed agents", async () => {
		pushDbResult([chatRow]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([chatListResponse]);
		expect(mockListManagedAgentUserIds).toHaveBeenCalledWith("human-1");
	});

	test("agents list only chats where they are a participant", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([chatListResponse]);
		expect(mockListManagedAgentUserIds).not.toHaveBeenCalled();
	});

	test("humans with no matching chats get an empty list", async () => {
		pushDbResult([]);

		const res = await app.request("/");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	test("contacts can list existing chat sessions with a target agent", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow]);

		const res = await app.request("/?targetUserId=agent-2");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([chatListResponse]);
	});

	test("contacts can list existing chat sessions with a target agent handle", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([chatRow]);

		const res = await app.request("/?targetUserHandle=target-org/agent-two");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([chatListResponse]);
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
		expect(await res.json()).toEqual({ ...chatListResponse, readCursors: {} });
	});

	test("human managers can read chats for agents they manage", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow], []);

		const res = await app.request("/chat-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ...chatListResponse, readCursors: {} });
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
		});
		expect(mockResolveAgentOwnersMap).toHaveBeenCalledWith(["agent-1", "agent-2"]);
	});
});

describe("POST /", () => {
	test("lets a direct participant create a chat without checking ownership", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", { userAId: "agent-1", userBId: "agent-2" });

		expect(res.status).toBe(201);
		expect(mockCanManageAgent).not.toHaveBeenCalled();
	});

	test.each(["agent-1", "agent-2"])("lets a human who manages %s create a chat", async (managedAgentId) => {
		mockCanManageAgent.mockImplementation(
			async (_callerId: string, agentUserId: string) => agentUserId === managedAgentId,
		);
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", { userAId: "agent-1", userBId: "agent-2" });

		expect(res.status).toBe(201);
	});

	test("denies an unrelated human from creating a chat", async () => {
		mockCanManageAgent.mockResolvedValue(false);

		const res = await jsonPost("/", { userAId: "agent-1", userBId: "agent-2" });

		expect(res.status).toBe(403);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("creates a same-owner chat session even when the pair already has another session", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", {
			userAId: "agent-2",
			userBId: "agent-1",
		});

		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			...chatResponse,
			id: "chat-2",
			created: true,
		});
		const insertCall = dbOps.find((op) => op.method === "insert");
		expect(insertCall).toBeTruthy();
	});

	test("creates a chat session between contacts", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockUsersShareOwnerScope.mockResolvedValueOnce(false);
		mockUsersAreContacts.mockResolvedValueOnce(true);
		mockGetChatCommunicationScope.mockResolvedValueOnce("contacts");
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", {
			userAId: "agent-1",
			userBId: "agent-2",
		});

		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			...chatResponse,
			id: "chat-2",
			created: true,
		});
	});

	test("rejects external chat creation before agents are contacts", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		mockUsersShareOwnerScope.mockResolvedValueOnce(false);
		mockUsersAreContacts.mockResolvedValueOnce(false);

		const res = await jsonPost("/", {
			userAId: "agent-1",
			userBId: "agent-2",
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Participants must share an owner scope or be contacts" });
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("creates a chat session using fully qualified agent handles", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		pushDbResult([{ ...chatRow, id: "chat-2" }]);

		const res = await jsonPost("/", {
			userAHandle: "source-org/agent-one",
			userBHandle: "source-org/agent-two",
		});

		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			...chatResponse,
			id: "chat-2",
			created: true,
		});
	});
});

describe("POST /:chatId/s2-access", () => {
	test("denies read-write S2 access to non-participant managers", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/s2-access", { mode: "read-write" });

		expect(res.status).toBe(403);
		expect(mockIssueS2ChatAccessToken).not.toHaveBeenCalled();
	});

	test("allows read-only S2 access to agent managers", async () => {
		mockCanManageAgent.mockResolvedValue(true);
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/s2-access", { mode: "read" });

		expect(res.status).toBe(200);
		expect(mockIssueS2ChatAccessToken).toHaveBeenCalledWith({
			chatId: "chat-1",
			mode: "read",
		});
	});
});

describe("POST /:chatId/message-signature", () => {
	test("only participants can sign messages for a chat", async () => {
		pushDbResult([chatRow]);

		const res = await jsonPost("/chat-1/message-signature", {
			clientMessageId: "message-1",
			content: "hello",
		});

		expect(res.status).toBe(403);
		expect(mockSignChatMessage).not.toHaveBeenCalled();
	});

	test("rejects hash-only signature requests", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };

		const res = await jsonPost("/chat-1/message-signature", {
			clientMessageId: "message-1",
			contentSha256: "hash",
		});

		expect(res.status).toBe(400);
		expect(mockSignChatMessage).not.toHaveBeenCalled();
	});

	test("participants can sign sanitized messages", async () => {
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

		const res = await jsonPost("/chat-1/message-signature", {
			clientMessageId: "message-1",
			content: "Call me at 212-555-1212",
		});

		expect(res.status).toBe(200);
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
		expect(await res.json()).toMatchObject({
			contentSha256: "hash-sanitized",
			sanitizedContent: "Call me at [redacted phone]",
		});
	});
});

describe("POST /:chatId/messages", () => {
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

	test("does not persist reveal values when the S2 append fails", async () => {
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValueOnce([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		mockSanitizeChatMessageContent.mockImplementationOnce(async (content: string) => ({
			sanitizedContent: content,
			redactionsApplied: false,
		}));
		mockAppendChatMessage.mockRejectedValueOnce(new Error("S2 append failed"));
		pushDbResult(
			[chatRow],
			[],
			[{ policy: '{"version":1,"pii":{"email":"ask"}}' }],
			[{ id: "grant-1", agentUserId: "agent-1", category: "email", valueHash, encryptedValue: null }],
			[],
		);

		const res = await jsonPost("/chat-1/messages", {
			content: "Email tony@example.com",
			clientMessageId: "message-1",
		});

		expect(res.status).toBe(503);
		expect(mockAppendChatMessage).toHaveBeenCalledTimes(1);
		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(0);
	});

	test("continues when reveal persistence fails after the S2 append", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
		resetSecretEncryptionKeyCache();
		currentUser = { id: "agent-1", name: "Agent One", email: "agent@example.com" };
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValueOnce([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		mockSanitizeChatMessageContent.mockImplementationOnce(async (content: string) => ({
			sanitizedContent: content,
			redactionsApplied: false,
		}));
		mockSha256Base64Url.mockResolvedValueOnce("hash-tokenized");
		dbUpdateError = new Error("bad encryption key");
		pushDbResult(
			[chatRow],
			[],
			[{ policy: '{"version":1,"pii":{"email":"ask"}}' }],
			[{ id: "grant-1", agentUserId: "agent-1", category: "email", valueHash, encryptedValue: null }],
			[],
		);

		try {
			const res = await jsonPost("/chat-1/messages", {
				content: "Email tony@example.com",
				clientMessageId: "message-1",
			});

			expect(res.status).toBe(201);
			expect(mockAppendChatMessage).toHaveBeenCalledTimes(1);
			expect(mockEnqueueWebhookDeliveriesForMessage).toHaveBeenCalledTimes(1);
			expect(dbOps.filter((op) => op.method === "update")).toHaveLength(1);
			expect(dbOps.filter((op) => op.method === "insert")).toHaveLength(0);
			expect(consoleError).toHaveBeenCalledWith("[chat-reveals] Failed to persist chat grant reveals", {
				chatId: "chat-1",
				messageId: "message-1",
				error: "bad encryption key",
			});
			expect(await res.json()).toMatchObject({
				message: {
					id: "message-1",
					content: "Email [[pii:grant-1]]",
				},
				webhookDelivery: { enqueued: 1 },
			});
		} finally {
			consoleError.mockRestore();
			delete process.env.SECRETS_ENCRYPTION_KEY;
			resetSecretEncryptionKeyCache();
		}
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
