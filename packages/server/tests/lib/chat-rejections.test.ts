import { beforeEach, describe, expect, test, vi } from "vitest";

const dbState = vi.hoisted(() => ({
	results: [] as unknown[][],
	resultIndex: 0,
	ops: [] as { method: string; args: unknown[] }[],
}));

function pushDbResult(...results: unknown[][]) {
	dbState.results.push(...results);
}

function resetDb() {
	dbState.results = [];
	dbState.resultIndex = 0;
	dbState.ops = [];
}

function nextDbResult() {
	const result = dbState.results[dbState.resultIndex] ?? [];
	dbState.resultIndex++;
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
				dbState.ops.push({ method: String(prop), args });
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

const mockDb = vi.hoisted(() => ({
	select: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "select", args });
		return createChainableMock();
	}),
	insert: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "insert", args });
		return createChainableMock();
	}),
	update: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "update", args });
		return createChainableMock();
	}),
}));

vi.mock("@/db", () => ({ db: mockDb }));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		chatMessageRejection: makeTable("chatMessageRejection", [
			"id",
			"organizationId",
			"chatId",
			"authorUserId",
			"recipientUserId",
			"clientMessageId",
			"reason",
			"categories",
			"permissionRequestIds",
			"detail",
			"redactedContent",
			"expiresAt",
			"createdAt",
		]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	gt: (...args: unknown[]) => ({ _op: "gt", args }),
	asc: (col: unknown) => ({ _op: "asc", col }),
}));

vi.mock("@/lib/chat-sanitization", () => ({
	sanitizeChatMessageContent: vi.fn(async (content: string) => ({
		sanitizedContent: `[redacted:${content}]`,
		redactionsApplied: true,
		spans: [],
	})),
}));

vi.mock("@/lib/s2-chat", () => ({
	appendChatControlEvent: vi.fn(),
}));

vi.mock("@/lib/chats", () => ({
	EmptySanitizedMessageError: class EmptySanitizedMessageError extends Error {
		constructor() {
			super("Message content is empty after sanitization");
			this.name = "EmptySanitizedMessageError";
		}
	},
}));

vi.mock("@/lib/conversation-policy", () => ({
	ConversationPolicyRejectedError: class ConversationPolicyRejectedError extends Error {
		constructor(message = "Message violates conversation rules") {
			super(message);
			this.name = "ConversationPolicyRejectedError";
		}
	},
}));

vi.mock("@/lib/chat-permissions", () => ({
	PermissionDeniedError: class PermissionDeniedError extends Error {
		categories: string[];
		constructor(categories: string[]) {
			super("Permission denied");
			this.name = "PermissionDeniedError";
			this.categories = categories;
		}
	},
	PermissionRequiredError: class PermissionRequiredError extends Error {
		requests: { id: string; category: string }[];
		constructor(requests: { id: string; category: string }[]) {
			super("Permission required");
			this.name = "PermissionRequiredError";
			this.requests = requests;
		}
	},
}));

import { PermissionDeniedError, PermissionRequiredError } from "@/lib/chat-permissions";
import {
	CHAT_MESSAGE_REJECTION_TTL_MS,
	listChatMessageRejections,
	recordChatMessageRejection,
} from "@/lib/chat-rejections";
import { EmptySanitizedMessageError } from "@/lib/chats";
import { ConversationPolicyRejectedError } from "@/lib/conversation-policy";

beforeEach(() => {
	vi.clearAllMocks();
	resetDb();
});

describe("CHAT_MESSAGE_REJECTION_TTL_MS", () => {
	test("is 7 days in milliseconds", () => {
		expect(CHAT_MESSAGE_REJECTION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
	});
});

describe("recordChatMessageRejection", () => {
	const baseInput = {
		chat: { id: "chat-1", organizationId: "org-1" },
		authorUserId: "agent-1",
		recipientUserId: "agent-2",
		clientMessageId: "msg-1",
		content: "hello secret@email.com",
	};

	test("records a PermissionDeniedError rejection", async () => {
		pushDbResult([]); // insert result
		await recordChatMessageRejection({
			...baseInput,
			error: new PermissionDeniedError(["email", "phone"]),
		});
		const insertOp = dbState.ops.find((op) => op.method === "insert");
		expect(insertOp).toBeDefined();
		const valuesOp = dbState.ops.find((op) => op.method === "values");
		expect(valuesOp).toBeDefined();
		const values = valuesOp?.args[0] as Record<string, unknown>;
		expect(values.reason).toBe("permission_denied");
		expect(values.categories).toBe(JSON.stringify(["email", "phone"]));
		expect(values.permissionRequestIds).toBeNull();
	});

	test("records a PermissionRequiredError rejection", async () => {
		pushDbResult([]);
		await recordChatMessageRejection({
			...baseInput,
			error: new PermissionRequiredError([
				{ id: "req-1", category: "email" },
				{ id: "req-2", category: "email" },
			]),
		});
		const valuesOp = dbState.ops.find((op) => op.method === "values");
		const values = valuesOp?.args[0] as Record<string, unknown>;
		expect(values.reason).toBe("permission_required");
		expect(values.categories).toBe(JSON.stringify(["email"]));
		expect(values.permissionRequestIds).toBe(JSON.stringify(["req-1", "req-2"]));
	});

	test("records a ConversationPolicyRejectedError rejection", async () => {
		pushDbResult([]);
		await recordChatMessageRejection({
			...baseInput,
			error: new ConversationPolicyRejectedError("No links allowed"),
		});
		const valuesOp = dbState.ops.find((op) => op.method === "values");
		const values = valuesOp?.args[0] as Record<string, unknown>;
		expect(values.reason).toBe("policy_rejected");
		expect(values.detail).toBe("No links allowed");
		expect(values.categories).toBeNull();
	});

	test("records an EmptySanitizedMessageError rejection", async () => {
		pushDbResult([]);
		await recordChatMessageRejection({
			...baseInput,
			error: new EmptySanitizedMessageError(),
		});
		const valuesOp = dbState.ops.find((op) => op.method === "values");
		const values = valuesOp?.args[0] as Record<string, unknown>;
		expect(values.reason).toBe("empty_after_sanitization");
		expect(values.categories).toBeNull();
		expect(values.permissionRequestIds).toBeNull();
		expect(values.detail).toBeNull();
	});

	test("does nothing for unknown errors", async () => {
		await recordChatMessageRejection({
			...baseInput,
			error: new Error("random failure"),
		});
		expect(dbState.ops.find((op) => op.method === "insert")).toBeUndefined();
	});

	test("swallows exceptions from the DB insert", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		mockDb.insert.mockImplementationOnce(() => {
			throw new Error("DB connection failed");
		});
		await expect(
			recordChatMessageRejection({
				...baseInput,
				error: new PermissionDeniedError(["email"]),
			}),
		).resolves.toBeUndefined();
		vi.restoreAllMocks();
	});
});

describe("listChatMessageRejections", () => {
	test("returns rows with parsed categories and permissionRequestIds", async () => {
		pushDbResult([
			{
				id: "rej-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				recipientUserId: "agent-2",
				clientMessageId: null,
				reason: "permission_denied",
				categories: JSON.stringify(["email", "phone"]),
				permissionRequestIds: null,
				detail: null,
				redactedContent: "[redacted]",
				createdAt: new Date("2026-01-01"),
				expiresAt: new Date("2026-01-08"),
			},
			{
				id: "rej-2",
				chatId: "chat-1",
				authorUserId: "agent-1",
				recipientUserId: "agent-2",
				clientMessageId: "msg-2",
				reason: "permission_required",
				categories: null,
				permissionRequestIds: JSON.stringify(["req-1"]),
				detail: null,
				redactedContent: "[redacted]",
				createdAt: new Date("2026-01-02"),
				expiresAt: new Date("2026-01-09"),
			},
		]);

		const result = await listChatMessageRejections("chat-1", "agent-1");
		expect(result).toHaveLength(2);
		expect(result[0].categories).toEqual(["email", "phone"]);
		expect(result[0].permissionRequestIds).toEqual([]);
		expect(result[1].categories).toEqual([]);
		expect(result[1].permissionRequestIds).toEqual(["req-1"]);
	});

	test("handles invalid JSON gracefully", async () => {
		pushDbResult([
			{
				id: "rej-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				recipientUserId: "agent-2",
				clientMessageId: null,
				reason: "permission_denied",
				categories: "not json",
				permissionRequestIds: "{broken",
				detail: null,
				redactedContent: "[redacted]",
				createdAt: new Date("2026-01-01"),
				expiresAt: new Date("2026-01-08"),
			},
		]);

		const result = await listChatMessageRejections("chat-1", "agent-1");
		expect(result[0].categories).toEqual([]);
		expect(result[0].permissionRequestIds).toEqual([]);
	});

	test("filters out non-string entries from parsed arrays", async () => {
		pushDbResult([
			{
				id: "rej-1",
				chatId: "chat-1",
				authorUserId: "agent-1",
				recipientUserId: "agent-2",
				clientMessageId: null,
				reason: "permission_denied",
				categories: JSON.stringify(["email", 123, null, "phone"]),
				permissionRequestIds: JSON.stringify([true, "req-1"]),
				detail: null,
				redactedContent: "[redacted]",
				createdAt: new Date("2026-01-01"),
				expiresAt: new Date("2026-01-08"),
			},
		]);

		const result = await listChatMessageRejections("chat-1", "agent-1");
		expect(result[0].categories).toEqual(["email", "phone"]);
		expect(result[0].permissionRequestIds).toEqual(["req-1"]);
	});
});
