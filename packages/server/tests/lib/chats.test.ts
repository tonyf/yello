import { describe, expect, test, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({
	user: {},
	member: {},
	chat: {},
	agentContact: {},
}));
vi.mock("drizzle-orm", () => ({
	aliasedTable: () => ({}),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
}));
vi.mock("@/lib/chat-permissions", () => ({
	getChatPolicy: vi.fn(),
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
vi.mock("@/lib/contact-policy", () => ({
	parseContactPolicy: vi.fn(),
}));
vi.mock("@/lib/conversation-policy", () => ({
	applyOutboundConversationPolicy: vi.fn(),
	ConversationPolicyRejectedError: class ConversationPolicyRejectedError extends Error {
		constructor(message = "Message violates conversation rules") {
			super(message);
			this.name = "ConversationPolicyRejectedError";
		}
	},
	ConversationPolicyUnavailableError: class ConversationPolicyUnavailableError extends Error {
		constructor(message = "Conversation policy review is unavailable") {
			super(message);
			this.name = "ConversationPolicyUnavailableError";
		}
	},
}));

import { PermissionDeniedError, PermissionRequiredError } from "@/lib/chat-permissions";
import {
	capabilityError,
	conversationPolicyErrorResponse,
	EmptySanitizedMessageError,
	isChatParticipant,
	isOrgInspector,
} from "@/lib/chats";
import { ConversationPolicyRejectedError, ConversationPolicyUnavailableError } from "@/lib/conversation-policy";

describe("isOrgInspector", () => {
	test("returns true for owner", () => {
		expect(isOrgInspector("owner")).toBe(true);
	});

	test("returns true for admin", () => {
		expect(isOrgInspector("admin")).toBe(true);
	});

	test("returns false for member", () => {
		expect(isOrgInspector("member")).toBe(false);
	});

	test("returns false for agent", () => {
		expect(isOrgInspector("agent")).toBe(false);
	});
});

describe("isChatParticipant", () => {
	const chat = { userAId: "user-1", userBId: "user-2" };

	test("returns true for userA", () => {
		expect(isChatParticipant(chat, "user-1")).toBe(true);
	});

	test("returns true for userB", () => {
		expect(isChatParticipant(chat, "user-2")).toBe(true);
	});

	test("returns false for other users", () => {
		expect(isChatParticipant(chat, "user-3")).toBe(false);
	});
});

describe("capabilityError", () => {
	test("returns an error object with the capability name", () => {
		expect(capabilityError("chats:send")).toEqual({
			error: "Agent runtime requires chats:send",
		});
	});
});

describe("EmptySanitizedMessageError", () => {
	test("has correct name and message", () => {
		const error = new EmptySanitizedMessageError();
		expect(error.name).toBe("EmptySanitizedMessageError");
		expect(error.message).toBe("Message content is empty after sanitization");
		expect(error).toBeInstanceOf(Error);
	});
});

describe("conversationPolicyErrorResponse", () => {
	function fakeContext() {
		return {
			json: (body: unknown, status?: number) => ({ body, status }) as unknown as Response,
		};
	}

	test("returns 400 for EmptySanitizedMessageError", () => {
		const c = fakeContext();
		const result = conversationPolicyErrorResponse(c, new EmptySanitizedMessageError()) as unknown as {
			body: { error: string };
			status: number;
		};
		expect(result.status).toBe(400);
		expect(result.body.error).toBe("Message content is empty after sanitization");
	});

	test("returns 403 for PermissionRequiredError with requests", () => {
		const c = fakeContext();
		const requests = [{ id: "req-1", category: "email" }];
		const result = conversationPolicyErrorResponse(c, new PermissionRequiredError(requests)) as unknown as {
			body: { error: string; requests: unknown[]; retryable: boolean };
			status: number;
		};
		expect(result.status).toBe(403);
		expect(result.body.error).toBe("permission_required");
		expect(result.body.retryable).toBe(true);
		expect(result.body.requests).toEqual(requests);
	});

	test("returns 403 for PermissionDeniedError", () => {
		const c = fakeContext();
		const result = conversationPolicyErrorResponse(c, new PermissionDeniedError(["email"])) as unknown as {
			body: { error: string; categories: string[]; retryable: boolean };
			status: number;
		};
		expect(result.status).toBe(403);
		expect(result.body.error).toBe("permission_denied");
		expect(result.body.retryable).toBe(false);
		expect(result.body.categories).toEqual(["email"]);
	});

	test("returns 403 for ConversationPolicyRejectedError", () => {
		const c = fakeContext();
		const result = conversationPolicyErrorResponse(c, new ConversationPolicyRejectedError("No links")) as unknown as {
			body: { error: string };
			status: number;
		};
		expect(result.status).toBe(403);
		expect(result.body.error).toBe("No links");
	});

	test("returns 503 for ConversationPolicyUnavailableError", () => {
		const c = fakeContext();
		const result = conversationPolicyErrorResponse(
			c,
			new ConversationPolicyUnavailableError("API key missing"),
		) as unknown as {
			body: { error: string };
			status: number;
		};
		expect(result.status).toBe(503);
		expect(result.body.error).toBe("API key missing");
	});

	test("returns null for unknown errors", () => {
		const c = fakeContext();
		expect(conversationPolicyErrorResponse(c, new Error("random"))).toBeNull();
	});
});
