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
		chatShareGrant: makeTable("chatShareGrant", ["chatId", "agentUserId", "category", "valueHash", "revokedAt"]),
		chatPermissionRequest: makeTable("chatPermissionRequest", [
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
vi.mock("@/lib/chat-sanitization", () => ({
	detectPiiSpans: (...a: unknown[]) => mockDetectPiiSpans(...a),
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
	hashShareValue,
	PermissionDeniedError,
	PermissionRequiredError,
} = await import("@/lib/chat-permissions");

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

describe("resolvePiiShareDecision", () => {
	test("redact-only policy returns redact categories without touching the db", async () => {
		const result = await resolvePiiShareDecision({
			content: "anything",
			chatPolicy: null,
			contactPolicy: null,
			sendContext,
		});
		expect(result.redactCategories).toEqual(["email", "ssn", "phone", "credit_card", "api_key"]);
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
		const valueHash = await hashShareValue("j@x.com");
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult([{ category: "email", valueHash }]); // grant select returns a match

		const result = await resolvePiiShareDecision({
			content: "email j@x.com",
			chatPolicy,
			contactPolicy: null,
			sendContext,
		});
		// email passes via the grant; the other categories keep the built-in redact default
		expect(result.redactCategories).toEqual(["ssn", "phone", "credit_card", "api_key"]);
		expect(mockNotify).not.toHaveBeenCalled();
	});

	test("ask whose prior request was denied fails terminally", async () => {
		mockDetectPiiSpans.mockReturnValue([{ category: "email", value: "j@x.com", maskedPreview: "j***@x.com" }]);
		const chatPolicy = normalizeChatPolicy({ pii: { email: "ask" } });
		pushDbResult(
			[],
			[{ id: "req-1", category: "email", valueHash: await hashShareValue("j@x.com"), status: "denied" }],
		);

		await expect(
			resolvePiiShareDecision({ content: "email j@x.com", chatPolicy, contactPolicy: null, sendContext }),
		).rejects.toBeInstanceOf(PermissionDeniedError);
		expect(dbOps.some((op) => op.method === "insert")).toBe(false);
	});
});
