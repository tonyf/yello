import { beforeEach, describe, expect, test, vi } from "vitest";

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

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/db/schema", () => {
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
vi.mock("@/lib/chat-sanitization", () => ({
	detectPiiSpans: (...a: unknown[]) => mockDetectPiiSpans(...a),
	sanitizeChatMessageContent: (...a: unknown[]) => mockSanitizeChatMessageContent(...a),
	maskPiiValue: (category: string, value: string) => `masked:${category}:${value}`,
}));

const mockNotify = vi.fn();
vi.mock("@/lib/notifications", () => ({
	notifyPiiShareRequested: (...a: unknown[]) => mockNotify(...a),
}));

const {
	resolveCategoryMode,
	resolvePiiShareDecision,
	normalizeChatPolicy,
	normalizeShareValue,
	hashShareValueForCategory,
	PermissionDeniedError,
	PermissionRequiredError,
} = await import("@/lib/chat-permissions");
const { applyOutboundConversationPolicy } = await import("@/lib/conversation-policy");

const sendContext = {
	chatId: "chat-1",
	organizationId: "org-1",
	agentUserId: "agent-1",
	contactUserId: "agent-2",
	requestedByUserId: "agent-1",
};

beforeEach(() => {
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
});

describe("resolveCategoryMode precedence", () => {
	test("chat policy overrides contact policy and built-in default", () => {
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		expect(resolveCategoryMode("email", chatPolicy, null)).toBe("ask");
		// unset category falls through to built-in redact default when no contact policy
		expect(resolveCategoryMode("phone", chatPolicy, null)).toBe("redact");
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
	test("redact-only policy returns redact categories without touching the db", async () => {
		const result = await resolvePiiShareDecision({
			content: "anything",
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});
		expect(result.redactCategories).toEqual(["email", "ssn", "phone", "credit_card", "api_key"]);
		expect(result.grantedSpans).toEqual([]);
		expect(dbOps).toHaveLength(0);
		expect(mockDetectPiiSpans).not.toHaveBeenCalled();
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

	test("ask with a matching grant lets the value pass", async () => {
		const valueHash = await hashShareValueForCategory("email", "j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null }]); // grant select returns a match

		const result = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});
		// email passes via the grant; the other categories keep the built-in redact default
		expect(result.redactCategories).toEqual(["ssn", "phone", "credit_card", "api_key"]);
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
		pushDbResult([
			{ id: "grant-email", category: "email", valueHash: emailHash, encryptedValue: null },
			{ id: "grant-phone", category: "phone", valueHash: phoneHash, encryptedValue: "ciphertext" },
		]);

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

	test("ask with a matching grant from the other sender lets the value pass", async () => {
		const valueHash = await hashShareValueForCategory("phone", "555-123-4567");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "phone", value: "+1 555 123 4567", maskedPreview: "(***) ***-4567" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { phone: "ask" } });
		pushDbResult([
			{ id: "grant-1", category: "phone", valueHash, encryptedValue: "ciphertext", agentUserId: "agent-2" },
		]);

		const result = await resolvePiiShareDecision({
			content: "call +1 555 123 4567",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.redactCategories).toEqual(["email", "ssn", "credit_card", "api_key"]);
		const grantWhere = dbOps.find((op) => op.method === "where");
		expect(JSON.stringify(grantWhere?.args)).not.toContain("chatShareGrant.agentUserId");
		expect(mockNotify).not.toHaveBeenCalled();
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
});

describe("applyOutboundConversationPolicy", () => {
	test("tokenizes granted values and backfills missing encrypted grant values", async () => {
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: null }], []);

		const result = await applyOutboundConversationPolicy("Email tony@example.com, then tony@example.com again.", {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Email [[pii:grant-1]], then [[pii:grant-1]] again.");
		expect(result.sanitizedContent).not.toContain("tony@example.com");
		expect(dbOps.filter((op) => op.method === "update")).toHaveLength(1);
		expect(dbOps.find((op) => op.method === "set")?.args[0]).toMatchObject({
			encryptedValue: "tony@example.com",
		});
	});

	test("tokenizes granted values without overwriting an existing ciphertext", async () => {
		const valueHash = await hashShareValueForCategory("email", "tony@example.com");
		mockDetectPiiSpans.mockReturnValue([
			{ category: "email", value: "tony@example.com", maskedPreview: "t***@example.com" },
		]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ id: "grant-1", category: "email", valueHash, encryptedValue: "ciphertext" }]);

		const result = await applyOutboundConversationPolicy("Email tony@example.com.", {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe("Email [[pii:grant-1]].");
		expect(dbOps.some((op) => op.method === "update")).toBe(false);
	});

	test("passes existing PII reference tokens through without permission errors", async () => {
		const content = "Use [[pii:550e8400-e29b-41d4-a716-446655440000]] for the approved value.";
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });

		const result = await applyOutboundConversationPolicy(content, {
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});

		expect(result.sanitizedContent).toBe(content);
		expect(dbOps).toHaveLength(0);
	});
});
