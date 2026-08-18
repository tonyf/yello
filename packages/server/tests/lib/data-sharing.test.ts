import { beforeEach, describe, expect, test, vi } from "vitest";

const tables = {
	chatShareGrant: {
		_name: "grant",
		id: {},
		chatId: {},
		fromAgentId: {},
		valueHash: {},
		revokedAt: {},
		encryptedValue: {},
	},
	chatPermissionRequest: { _name: "request", chatId: {}, fromAgentId: {}, valueHash: {} },
};
let rows: Record<string, unknown[]>;

function selectChain() {
	let table = "";
	const chain = {
		from(value: { _name: string }) {
			table = value._name;
			return chain;
		},
		where() {
			return Promise.resolve(rows[table] ?? []);
		},
	};
	return chain;
}

const updateSet = vi.fn();
vi.mock("@server/db", () => ({
	db: {
		select: () => selectChain(),
		update: () => ({ set: updateSet.mockReturnValue({ where: vi.fn(async () => []) }) }),
	},
}));
vi.mock("@server/db/schema", () => tables);
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => args,
	eq: (...args: unknown[]) => args,
	inArray: (...args: unknown[]) => args,
	isNull: (...args: unknown[]) => args,
}));

const detectPiiSpans = vi.fn();
const sanitizeChatMessageContent = vi.fn();
vi.mock("@server/features/data-sharing/pii", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/data-sharing/pii")>()),
	detectPiiSpans,
	hashPiiValue: vi.fn(async (_category: string, value: string) => `hash:${value}`),
	sanitizeChatMessageContent,
}));

const createPermissionRequest = vi.fn();
const resetPermissionRequest = vi.fn();
vi.mock("@server/features/data-sharing/requests", () => ({
	createPermissionRequest,
	resetPermissionRequest,
	permissionRequestStatus: (row: { approvedAt: Date | null; deniedAt: Date | null; expiresAt: Date | null }) =>
		row.approvedAt
			? "approved"
			: row.deniedAt
				? "denied"
				: row.expiresAt && row.expiresAt <= new Date()
					? "expired"
					: "pending",
}));
vi.mock("@server/features/chat/access", () => ({ getDirectionalContactPolicy: vi.fn(async () => null) }));

const { enforceOutboundPii, PermissionDeniedError, PermissionRequiredError } = await import(
	"@server/features/data-sharing/enforcement"
);
const { normalizeChatPolicy, resolveCategoryModes } = await import("@server/features/data-sharing/policy");
const { PII_CATEGORIES } = await import("@server/features/contacts/contact-policy");

const sendContext = {
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
};

beforeEach(() => {
	rows = { grant: [], request: [] };
	detectPiiSpans.mockReset();
	detectPiiSpans.mockReturnValue([]);
	sanitizeChatMessageContent.mockReset();
	sanitizeChatMessageContent.mockImplementation((content: string) => ({
		sanitizedContent: content,
		redactionsApplied: false,
		spans: [],
	}));
	createPermissionRequest.mockReset();
	resetPermissionRequest.mockReset();
	updateSet.mockClear();
});

describe("deterministic outbound PII enforcement", () => {
	test("redacts configured categories before storage", async () => {
		detectPiiSpans.mockReturnValue([
			{ category: "email", value: "a@example.com", maskedPreview: "a***@example.com" },
		]);
		sanitizeChatMessageContent.mockReturnValue({
			sanitizedContent: "Email [redacted email]",
			redactionsApplied: true,
			spans: [],
		});
		const result = await enforceOutboundPii({
			content: "Email a@example.com",
			chatPolicy: normalizeChatPolicy({ pii: { email: "redact" } }),
			contactPolicy: null,
			sendContext,
		});
		expect(result.sanitizedContent).not.toContain("a@example.com");
		expect(result.redactionsApplied).toBe(true);
	});

	test("the seeded same-owner all-allow policy passes default-redact categories through untouched", async () => {
		// Shape must match what POST /chats seeds for same-owner pairs.
		const seeded = normalizeChatPolicy({
			pii: Object.fromEntries(PII_CATEGORIES.map((category) => [category, "allow"])),
		});
		expect(resolveCategoryModes(seeded, null)).toEqual(
			Object.fromEntries(PII_CATEGORIES.map((category) => [category, "allow"])),
		);

		detectPiiSpans.mockReturnValue([
			{ category: "email", value: "a@example.com", maskedPreview: "a***@example.com" },
		]);
		const result = await enforceOutboundPii({
			content: "Email a@example.com",
			chatPolicy: seeded,
			contactPolicy: null,
			sendContext,
		});
		expect(result.sanitizedContent).toBe("Email a@example.com");
		expect(result.redactionsApplied).toBe(false);
		expect(result.pendingReveals).toEqual([]);
		expect(createPermissionRequest).not.toHaveBeenCalled();
		expect(sanitizeChatMessageContent).toHaveBeenCalledWith("Email a@example.com", []);
	});

	test("deny mode blocks the send terminally", async () => {
		detectPiiSpans.mockReturnValue([
			{ category: "email", value: "a@example.com", maskedPreview: "a***@example.com" },
		]);
		await expect(
			enforceOutboundPii({
				content: "Email a@example.com",
				chatPolicy: normalizeChatPolicy({ pii: { email: "deny" } }),
				contactPolicy: null,
				sendContext,
			}),
		).rejects.toBeInstanceOf(PermissionDeniedError);
	});

	test("ask mode creates a retryable request when no grant exists", async () => {
		detectPiiSpans.mockReturnValue([
			{ category: "email", value: "a@example.com", maskedPreview: "a***@example.com" },
		]);
		createPermissionRequest.mockResolvedValue({
			created: true,
			preview: "a***@example.com",
			row: { id: "request-1", approvedAt: null, deniedAt: null, expiresAt: new Date(Date.now() + 60_000) },
		});
		const error = await enforceOutboundPii({
			content: "Email a@example.com",
			chatPolicy: normalizeChatPolicy({ pii: { email: "ask" } }),
			contactPolicy: null,
			sendContext,
		}).catch((caught) => caught);
		expect(error).toBeInstanceOf(PermissionRequiredError);
		expect(error.requests).toEqual([
			{ id: "request-1", kind: "pii", category: "email", preview: "a***@example.com", status: "pending" },
		]);
	});

	test("approved sender-owned grants tokenize raw values and request reveal persistence", async () => {
		detectPiiSpans.mockReturnValue([
			{ category: "email", value: "a@example.com", maskedPreview: "a***@example.com" },
		]);
		rows.grant = [
			{
				id: "grant-1",
				chatId: "chat-1",
				fromAgentId: "agent-1",
				category: "email",
				valueHash: "hash:a@example.com",
				encryptedValue: null,
				revokedAt: null,
			},
		];
		const result = await enforceOutboundPii({
			content: "Email a@example.com",
			chatPolicy: normalizeChatPolicy({ pii: { email: "ask" } }),
			contactPolicy: null,
			sendContext,
		});
		expect(result.sanitizedContent).toBe("Email [[pii:grant-1]]");
		expect(result.pendingReveals).toEqual([{ grantId: "grant-1", value: "a@example.com" }]);
	});

	test("forged, revoked, and wrong-sender tokens are escaped instead of becoming revealable", async () => {
		const id = "550e8400-e29b-41d4-a716-446655440000";
		const enforceToken = () =>
			enforceOutboundPii({
				content: `Use [[pii:${id}]]`,
				chatPolicy: null,
				contactPolicy: null,
				sendContext,
			});

		expect((await enforceToken()).sanitizedContent).toBe(`Use [pii:${id}]`);

		rows.grant = [
			{
				id,
				chatId: "chat-1",
				fromAgentId: "agent-1",
				toAgentId: "agent-2",
				category: "email",
				valueHash: "hash",
				revokedAt: new Date(),
			},
		];
		expect((await enforceToken()).sanitizedContent).toBe(`Use [pii:${id}]`);

		rows.grant = [
			{
				id,
				chatId: "chat-1",
				fromAgentId: "agent-2",
				toAgentId: "agent-1",
				category: "email",
				valueHash: "hash",
				revokedAt: null,
			},
		];
		expect((await enforceToken()).sanitizedContent).toBe(`Use [pii:${id}]`);
	});
});
