import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// --- db mock (ordered chainable proxy, mirrors tests/api/chats.test.ts) ---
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
};

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		chatShareGrant: makeTable("chatShareGrant", [
			"id",
			"chatId",
			"agentUserId",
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
			"decidedByUserId",
			"decidedAt",
			"requestedByUserId",
			"expiresAt",
		]),
		chatPolicy: makeTable("chatPolicy", ["chatId", "senderUserId", "policy"]),
	};
});
vi.mock("drizzle-orm", () => ({
	eq: (...a: unknown[]) => ({ _op: "eq", a }),
	and: (...a: unknown[]) => ({ _op: "and", a }),
	inArray: (...a: unknown[]) => ({ _op: "inArray", a }),
	isNull: (...a: unknown[]) => ({ _op: "isNull", a }),
}));

const mockDetectPiiSpans = vi.fn();
const mockSanitizeChatMessageContent = vi.fn();
vi.mock("@server/features/chat/chat-sanitization", () => ({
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
	detectPiiSpans: (...a: unknown[]) => mockDetectPiiSpans(...a),
	sanitizeChatMessageContent: (...a: unknown[]) => mockSanitizeChatMessageContent(...a),
	maskPiiValue: (category: string, value: string) => `masked:${category}:${value}`,
}));

const mockNotify = vi.fn();
vi.mock("@server/features/notifications", () => ({
	notifyPiiShareRequested: (...a: unknown[]) => mockNotify(...a),
}));

const mockResponsesCreate = vi.fn();
vi.mock("openai", () => ({
	OpenAI: vi.fn(() => ({ responses: { create: mockResponsesCreate } })),
}));

const {
	resolveCategoryMode,
	resolvePiiShareDecision,
	normalizeChatPolicy,
	normalizeShareValue,
	hashShareValueForCategory,
	PermissionDeniedError,
	PermissionRequiredError,
} = await import("@server/features/chat/chat-permissions");
const { DEFAULT_PII_MODES, PII_CATEGORIES } = await import("@server/features/contacts/contact-policy");
const { applyOutboundConversationPolicy, ConversationPolicyRejectedError, persistGrantReveals } = await import(
	"@server/features/chat/conversation-policy"
);
const { resetSecretEncryptionKeyCache } = await import("@server/infra/secret-encryption");

const DEFAULT_REDACT_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact");
const DEFAULT_ALLOW_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "allow");

const sendContext = {
	chatId: "chat-1",
	agentUserId: "agent-1",
	contactUserId: "agent-2",
	requestedByUserId: "agent-1",
	relationshipGeneration: null,
};

beforeEach(() => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
	resetSecretEncryptionKeyCache();
	resetDb();
	mockDetectPiiSpans.mockReset();
	mockDetectPiiSpans.mockReturnValue([]);
	mockSanitizeChatMessageContent.mockReset();
	mockSanitizeChatMessageContent.mockImplementation(async (content: string) => ({
		sanitizedContent: content,
		redactionsApplied: false,
		spans: [],
	}));
	mockNotify.mockReset();
	mockResponsesCreate.mockReset();
});

afterEach(() => {
	delete process.env.SECRETS_ENCRYPTION_KEY;
	resetSecretEncryptionKeyCache();
});

describe("resolveCategoryMode precedence", () => {
	test("chat policy overrides contact policy and built-in default", () => {
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		expect(resolveCategoryMode("email", chatPolicy, null)).toBe("ask");
		// unset categories fall through to the built-in category default when no contact policy exists.
		expect(resolveCategoryMode("phone", chatPolicy, null)).toBe("redact");
		expect(resolveCategoryMode("url", chatPolicy, null)).toBe("allow");
	});

	test("chat policy parsing clamps tier-2 ask and deny modes to defaults", () => {
		expect(normalizeChatPolicy({ pii: { person: "ask", address: "deny", date: "redact" } })?.pii).toMatchObject({
			person: "allow",
			address: "allow",
			date: "redact",
		});
	});
});

describe("share value normalization and hashing", () => {
	test("normalizes values by PII category", () => {
		expect(normalizeShareValue("phone", "(555) 123-4567")).toBe("5551234567");
		expect(normalizeShareValue("phone", "555-123-4567")).toBe("5551234567");
		expect(normalizeShareValue("phone", "+1 555 123 4567")).toBe("5551234567");
		expect(normalizeShareValue("email", "Foo@Example.COM")).toBe("foo@example.com");
		expect(normalizeShareValue("api_key", "  AbC-123  ")).toBe("AbC-123");
	});

	test("category-aware hashing matches equivalent phone formats", async () => {
		await expect(hashShareValueForCategory("phone", "(555) 123-4567")).resolves.toBe(
			await hashShareValueForCategory("phone", "+1 555 123 4567"),
		);
	});
});

describe("resolvePiiShareDecision", () => {
	test("default policy returns default redact categories without touching the db", async () => {
		const result = await resolvePiiShareDecision({
			content: "anything",
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});
		expect(result.redactCategories).toEqual(DEFAULT_REDACT_CATEGORIES);
		expect(result.grantedSpans).toEqual([]);
		expect(result.tokenActions).toEqual([]);
		expect(dbOps).toHaveLength(0);
		expect(mockDetectPiiSpans).toHaveBeenCalledWith("anything", DEFAULT_ALLOW_CATEGORIES);
	});

	test("deny mode fails the send terminally", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "deny" } });
		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toMatchObject({ name: "PermissionDeniedError", categories: ["email"] });
	});

	test("ask with no grant raises a per-value request and notifies", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([], []); // grant select (none), request select (none); insert await consumes []

		const error = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toHaveLength(1);
		expect(error.requests[0]).toMatchObject({
			kind: "pii",
			category: "email",
			preview: "j***@x.com",
			status: "pending",
		});
		expect(dbOps.some((op) => op.method === "insert")).toBe(true);
		expect(mockNotify).toHaveBeenCalledTimes(1);
	});

	test("dedupes same-normalized ask values in one message and uses the persisted request id", async () => {
		mockDetectPiiSpans.mockReturnValue([
			{ category: "phone", value: "+1 555 123 4567", maskedPreview: "***4567" },
			{ category: "phone", value: "(555) 123-4567", maskedPreview: "***4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { phone: "ask" } });
		pushDbResult([], [], [{ id: "req-stored", status: "pending" }]);

		const error = await resolvePiiShareDecision({
			content: "Call +1 555 123 4567 or (555) 123-4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toEqual([
			{ id: "req-stored", kind: "pii", category: "phone", preview: "***4567", status: "pending" },
		]);
		expect(dbOps.filter((op) => op.method === "insert")).toHaveLength(1);
		expect(mockNotify).toHaveBeenCalledTimes(1);
	});

	test("uses the persisted request row when insert loses a race", async () => {
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([], [], [], [{ id: "req-race", category: "email", valueHash, status: "pending" }]);

		const error = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toEqual([
			{ id: "req-race", kind: "pii", category: "email", preview: "j***@x.com", status: "pending" },
		]);
		expect(dbOps.filter((op) => op.method === "insert")).toHaveLength(1);
		expect(dbOps.filter((op) => op.method === "select")).toHaveLength(3);
	});

	test("treats a denied persisted race fallback as terminal", async () => {
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([], [], [], [{ id: "req-denied", category: "email", valueHash, status: "denied" }]);

		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toBeInstanceOf(PermissionDeniedError);
		expect(mockNotify).not.toHaveBeenCalled();
	});

	test("ask with a matching grant lets the value pass", async () => {
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null, agentUserId: "agent-1" }], []); // grant, request

		const result = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});
		// email passes via the grant; the other categories keep their built-in defaults.
		expect(result.redactCategories).toEqual(DEFAULT_REDACT_CATEGORIES.filter((category) => category !== "email"));
		expect(result.grantedSpans).toEqual([
			{ grantId: "grant-1", category: "email", value: "j@x.com", encryptedValueMissing: true },
		]);
		expect(mockNotify).not.toHaveBeenCalled();
	});

	test("ask with matching grants returns grant spans with ciphertext state", async () => {
		const emailHash = await hashShareValueForCategory("email", "j@x.com");
		const phoneHash = await hashShareValueForCategory("phone", "555-123-4567");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" },
			{ category: "phone", value: "555-123-4567", maskedPreview: "***4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask", phone: "ask" } });
		pushDbResult(
			[
				{
					id: "grant-email",
					category: "email",
					valueHash: emailHash,
					encryptedValue: null,
					agentUserId: "agent-1",
				},
				{
					id: "grant-phone",
					category: "phone",
					valueHash: phoneHash,
					encryptedValue: "ciphertext",
					agentUserId: "agent-1",
				},
			],
			[],
		);

		const result = await resolvePiiShareDecision({
			content: "email j@x.com phone 555-123-4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.grantedSpans).toEqual([
			{ grantId: "grant-email", category: "email", value: "j@x.com", encryptedValueMissing: true },
			{ grantId: "grant-phone", category: "phone", value: "555-123-4567", encryptedValueMissing: false },
		]);
	});

	test("ask with only the counterpart's grant re-prompts the sender instead of using it", async () => {
		const valueHash = await hashShareValueForCategory("phone", "555-123-4567");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "phone", value: "+1 555 123 4567", maskedPreview: "(***) ***-4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { phone: "ask" } });
		// Only the counterpart (agent-2) has an active grant for this value; the sender (agent-1) does not.
		// A grant is owned/revoked per disclosing side, so it must not authorize the sender's disclosure.
		pushDbResult(
			[{ id: "grant-1", category: "phone", valueHash, encryptedValue: "ciphertext", agentUserId: "agent-2" }],
			[],
		);

		const error = await resolvePiiShareDecision({
			content: "call +1 555 123 4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toHaveLength(1);
		expect(error.requests[0]).toMatchObject({ kind: "pii", category: "phone", status: "pending" });
		expect(dbOps.some((op) => op.method === "insert")).toBe(true);
		// Selection stays in-memory: the grant query still fetches both sides, then filters by owner.
		const grantWhere = dbOps.find((op) => op.method === "where");
		expect(JSON.stringify(grantWhere?.args)).not.toContain("chatShareGrant.agentUserId");
		expect(mockNotify).toHaveBeenCalledTimes(1);
	});

	test("prefers the sender's own grant when both participants approved the same value", async () => {
		const valueHash = await hashShareValueForCategory("phone", "555-123-4567");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "phone", value: "(555) 123-4567", maskedPreview: "(***) ***-4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { phone: "ask" } });
		pushDbResult(
			[
				{
					id: "grant-counterpart",
					category: "phone",
					valueHash,
					encryptedValue: "ciphertext",
					agentUserId: "agent-2",
				},
				{ id: "grant-sender", category: "phone", valueHash, encryptedValue: "ciphertext", agentUserId: "agent-1" },
			],
			[],
		);

		const result = await resolvePiiShareDecision({
			content: "call (555) 123-4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.grantedSpans).toEqual([
			{ grantId: "grant-sender", category: "phone", value: "(555) 123-4567", encryptedValueMissing: false },
		]);
	});

	test("re-prompts a sender whose own grant was revoked even if the counterpart's is still active", async () => {
		const valueHash = await hashShareValueForCategory("phone", "555-123-4567");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "phone", value: "(555) 123-4567", maskedPreview: "(***) ***-4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { phone: "ask" } });
		// The sender's grant was revoked (active-only query drops it); only the counterpart's remains. The
		// sender's prior request is still "approved" and must reset to pending rather than reuse the grant.
		pushDbResult(
			[
				{
					id: "grant-counterpart",
					category: "phone",
					valueHash,
					encryptedValue: "ciphertext",
					agentUserId: "agent-2",
				},
			],
			[{ id: "req-sender", category: "phone", valueHash, status: "approved" }],
			[],
		);

		const error = await resolvePiiShareDecision({
			content: "call (555) 123-4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toEqual([
			{ id: "req-sender", kind: "pii", category: "phone", preview: "(***) ***-4567", status: "pending" },
		]);
		// No new request is inserted; the stale approved request is reset back to pending.
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(dbOps.some((op) => op.method === "update")).toBe(true);
		expect(mockNotify).toHaveBeenCalledTimes(1);
	});

	test("ask whose prior request was denied fails terminally", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult(
			[],
			[
				{
					id: "req-1",
					category: "email",
					valueHash: await hashShareValueForCategory("email", "j@x.com"),
					status: "denied",
				},
			],
		);

		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toBeInstanceOf(PermissionDeniedError);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("allow-mode value whose prior request was denied fails terminally", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "allow" } });
		pushDbResult([
			{
				id: "req-1",
				category: "email",
				valueHash: await hashShareValueForCategory("email", "j@x.com"),
				status: "denied",
			},
		]);

		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toMatchObject({ name: "PermissionDeniedError", categories: ["email"] });
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("a denied request row for a model-only category never blocks an allow-mode send", async () => {
		// Model-only (tier-2) categories cannot be ask/deny, so a stray denied
		// `date` request (e.g. created before the schema rejected them) must not
		// gate future sends of matching values.
		mockDetectPiiSpans.mockReturnValue([{ category: "date", value: "2026-07-02", maskedPreview: "2***2" }]);
		const chatPolicy = normalizeChatPolicy({ pii: {} });
		pushDbResult([
			{
				id: "req-1",
				category: "date",
				valueHash: await hashShareValueForCategory("date", "2026-07-02"),
				status: "denied",
			},
		]);

		const result = await resolvePiiShareDecision({
			content: "due 2026-07-02",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.grantedSpans).toEqual([]);
		expect(result.tokenActions).toEqual([]);
	});

	test("allow-mode value with no denial passes without raising a request", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "allow" } });
		pushDbResult([]);

		const result = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.grantedSpans).toEqual([]);
		expect(result.tokenActions).toEqual([]);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
		expect(mockNotify).not.toHaveBeenCalled();
	});

	test("resets a stale approved request to pending when no active grant exists", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([], [{ id: "req-approved", category: "email", valueHash, status: "approved" }]);

		const error = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toEqual([
			{ id: "req-approved", kind: "pii", category: "email", preview: "j***@x.com", status: "pending" },
		]);
		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(1);
		expect(dbOps.find((op) => op.method === "set")?.args[0]).toMatchObject({
			status: "pending",
			decidedByUserId: null,
			decidedAt: null,
			requestedByUserId: "agent-1",
			expiresAt: expect.any(Date),
		});
	});

	test("sender-denied request blocks even when an active chat grant exists", async () => {
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult(
			[{ id: "grant-1", category: "email", valueHash, encryptedValue: "ciphertext" }],
			[{ id: "req-1", category: "email", valueHash, status: "denied" }],
		);

		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toBeInstanceOf(PermissionDeniedError);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});

	test("active token is denied when its category is deny-mode", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440000";
		const chatPolicy = normalizeChatPolicy({ pii: { email: "deny" } });
		pushDbResult([{ id: grantId, category: "email", valueHash: "hash-1", revokedAt: null }]);

		await expect(
			resolvePiiShareDecision({
				content: `Use [[pii:${grantId}]].`,
				chatPolicy,
				contactPolicy: null,
				sendContext,
			}),
		).rejects.toBeInstanceOf(PermissionDeniedError);
	});

	test("active token is redacted when its category is redact-mode", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440001";
		pushDbResult([{ id: grantId, category: "email", valueHash: "hash-1", revokedAt: null }]);

		const result = await resolvePiiShareDecision({
			content: `Use [[pii:${grantId}]].`,
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});

		expect(result.tokenActions).toEqual([{ grantId, action: "redact", category: "email" }]);
	});

	test("active ask-mode token is denied when the sender has a denied request", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440002";
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult(
			[{ id: grantId, category: "email", valueHash: "hash-1", revokedAt: null }],
			[{ id: "req-1", category: "email", valueHash: "hash-1", status: "denied" }],
		);

		await expect(
			resolvePiiShareDecision({
				content: `Use [[pii:${grantId}]].`,
				chatPolicy,
				contactPolicy: null,
				sendContext,
			}),
		).rejects.toBeInstanceOf(PermissionDeniedError);
	});

	test("active ask and allow-mode tokens pass when no sender denial exists", async () => {
		const askGrantId = "550e8400-e29b-41d4-a716-446655440003";
		const allowGrantId = "550e8400-e29b-41d4-a716-446655440004";

		pushDbResult(
			[{ id: askGrantId, category: "email", valueHash: "hash-1", revokedAt: null }],
			[],
			[{ id: allowGrantId, category: "email", valueHash: "hash-1", revokedAt: null }],
			[],
		);

		await expect(
			resolvePiiShareDecision({
				content: `Use [[pii:${askGrantId}]].`,
				chatPolicy: normalizeChatPolicy({ pii: { email: "ask" } }),
				contactPolicy: null,
				sendContext,
			}),
		).resolves.toMatchObject({ tokenActions: [] });
		await expect(
			resolvePiiShareDecision({
				content: `Use [[pii:${allowGrantId}]].`,
				chatPolicy: normalizeChatPolicy({ pii: { email: "allow" } }),
				contactPolicy: null,
				sendContext,
			}),
		).resolves.toMatchObject({ tokenActions: [] });
	});

	test("unknown or cross-chat token is escaped", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440005";
		pushDbResult([]);

		const result = await resolvePiiShareDecision({
			content: `Use [[pii:${grantId}]].`,
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});

		expect(result.tokenActions).toEqual([{ grantId, action: "escape", category: null }]);
	});

	test("revoked token passes through without action", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440006";
		pushDbResult([{ id: grantId, category: "email", valueHash: "hash-1", revokedAt: new Date() }]);

		const result = await resolvePiiShareDecision({
			content: `Use [[pii:${grantId}]].`,
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});

		expect(result.tokenActions).toEqual([]);
	});

	test("content without tokens does not issue a grant-by-id query", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([], []);

		await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		}).catch(() => undefined);

		const wherePayloads = dbOps.filter((op) => op.method === "where").map((op) => JSON.stringify(op.args));
		expect(wherePayloads.some((payload) => payload.includes("chatShareGrant.id"))).toBe(false);
	});
});

describe("applyOutboundConversationPolicy", () => {
	test("tokenizes granted values and returns pending reveals without writing them", async () => {
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null, agentUserId: "agent-1" }], []);

		const result = await applyOutboundConversationPolicy("Email tony@example.com, then tony@example.com again.", {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Email [[pii:grant-1]], then [[pii:grant-1]] again.");
		expect(result.sanitizedContent).not.toContain("tony@example.com");
		expect(result.pendingReveals).toEqual([{ grantId: "grant-1", value: "tony@example.com" }]);
		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(0);
	});

	test("tokenizes granted values longest-first when one value is a substring of another", async () => {
		const shortValue = "sk_live_shared";
		const longValue = "sk_live_shared_tail";
		const shortHash = await hashShareValueForCategory("api_key", shortValue);
		const longHash = await hashShareValueForCategory("api_key", longValue);
		mockDetectPiiSpans.mockReturnValue([
			{ category: "api_key", value: shortValue, maskedPreview: "sk_***ared" },
			{ category: "api_key", value: longValue, maskedPreview: "sk_***tail" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { api_key: "ask" } });
		pushDbResult(
			[
				{
					id: "grant-short",
					category: "api_key",
					valueHash: shortHash,
					encryptedValue: null,
					agentUserId: "agent-1",
				},
				{
					id: "grant-long",
					category: "api_key",
					valueHash: longHash,
					encryptedValue: null,
					agentUserId: "agent-1",
				},
			],
			[],
		);

		const result = await applyOutboundConversationPolicy(`Use ${longValue} and ${shortValue}.`, {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Use [[pii:grant-long]] and [[pii:grant-short]].");
		expect(result.sanitizedContent).not.toContain("tail");
	});

	test("persists pending reveal values with a guarded grant update", async () => {
		await persistGrantReveals([{ grantId: "grant-1", value: "tony@example.com" }]);

		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(1);
		// The value is stored encrypted and can only be recovered with the configured key.
		const stored = dbOps.find((op) => op.method === "set")?.args[0] as { encryptedValue: string };
		const { decryptSecret } = await import("@server/infra/secret-encryption");
		expect(await decryptSecret(stored.encryptedValue)).toBe("tony@example.com");
		const wherePayload = JSON.stringify(dbOps.find((op) => op.method === "where")?.args);
		expect(wherePayload).toContain("chatShareGrant.id");
		expect(wherePayload).toContain("chatShareGrant.revokedAt");
		expect(wherePayload).toContain("chatShareGrant.encryptedValue");
	});

	test("tokenizes granted values without overwriting an existing ciphertext", async () => {
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([
			{ id: "grant-1", category: "email", valueHash, encryptedValue: "ciphertext", agentUserId: "agent-1" },
		]);

		const result = await applyOutboundConversationPolicy("Email tony@example.com.", {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Email [[pii:grant-1]].");
		expect(result.pendingReveals).toEqual([]);
		expect(dbOps.some((op) => op.method === "update")).toBe(false);
	});

	test("escapes unknown PII reference tokens before storage", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440010";
		pushDbResult([]);

		const result = await applyOutboundConversationPolicy(`Use [[pii:${grantId}]] for the approved value.`, {
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe(`Use [pii:${grantId}] for the approved value.`);
		expect(result.pendingReveals).toEqual([]);
	});

	test("redacts PII reference tokens when token validation returns a redact action", async () => {
		const grantId = "550e8400-e29b-41d4-a716-446655440011";
		pushDbResult([{ id: grantId, category: "email", valueHash: "hash-1", revokedAt: null }]);

		const result = await applyOutboundConversationPolicy(`Use [[pii:${grantId}]].`, {
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Use [redacted email].");
		expect(result.redactionsApplied).toBe(true);
		expect(result.pendingReveals).toEqual([]);
	});

	test("returns pending reveals after conversation review allows the message", async () => {
		const previousApiKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "test-openai-key";
		mockResponsesCreate.mockResolvedValue({ output_text: '{"allow":true,"reason":""}' });
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null, agentUserId: "agent-1" }], []);

		try {
			const result = await applyOutboundConversationPolicy("Email tony@example.com.", {
				chatPolicy: normalizeChatPolicy({ pii: { email: "ask" } }),
				contactPolicy: {
					version: 2,
					rules: { communication: { instructions: { mode: "review", text: "Only scheduling." } } },
				},
				sendContext,
			});

			expect(result.sanitizedContent).toBe("Email [[pii:grant-1]].");
			expect(result.pendingReveals).toEqual([{ grantId: "grant-1", value: "tony@example.com" }]);
			expect(dbOps.filter((op) => op.method === "update")).toHaveLength(0);
		} finally {
			if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = previousApiKey;
		}
	});

	test("does not return pending reveals when conversation review rejects the message", async () => {
		const previousApiKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "test-openai-key";
		mockResponsesCreate.mockResolvedValue({ output_text: '{"allow":false,"reason":"No billing details."}' });
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null, agentUserId: "agent-1" }], []);

		try {
			await expect(
				applyOutboundConversationPolicy("Email tony@example.com.", {
					chatPolicy: normalizeChatPolicy({ pii: { email: "ask" } }),
					contactPolicy: {
						version: 2,
						rules: { communication: { instructions: { mode: "review", text: "Only scheduling." } } },
					},
					sendContext,
				}),
			).rejects.toBeInstanceOf(ConversationPolicyRejectedError);
			expect(dbOps.some((op) => op.method === "update")).toBe(false);
		} finally {
			if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = previousApiKey;
		}
	});
});
