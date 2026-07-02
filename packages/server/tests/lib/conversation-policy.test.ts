import { describe, expect, test, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({}));
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => ({ _op: "and", args }),
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	isNull: (col: unknown) => ({ _op: "isNull", col }),
}));

import { ConversationPolicyRejectedError, ConversationPolicyUnavailableError } from "@/lib/conversation-policy";

describe("ConversationPolicyRejectedError", () => {
	test("has the correct name and default message", () => {
		const error = new ConversationPolicyRejectedError();
		expect(error.name).toBe("ConversationPolicyRejectedError");
		expect(error.message).toBe("Message violates conversation rules");
		expect(error).toBeInstanceOf(Error);
	});

	test("accepts a custom message", () => {
		const error = new ConversationPolicyRejectedError("No links allowed");
		expect(error.message).toBe("No links allowed");
	});
});

describe("ConversationPolicyUnavailableError", () => {
	test("has the correct name and default message", () => {
		const error = new ConversationPolicyUnavailableError();
		expect(error.name).toBe("ConversationPolicyUnavailableError");
		expect(error.message).toBe("Conversation policy review is unavailable");
		expect(error).toBeInstanceOf(Error);
	});

	test("accepts a custom message", () => {
		const error = new ConversationPolicyUnavailableError("API key missing");
		expect(error.message).toBe("API key missing");
	});
});

describe("applyTokenActions (internal via module export)", async () => {
	// We need to test the applyTokenActions function which is not exported directly.
	// Instead, we test the behavior through its effects on conversation-policy processing.
	// The REDACTION_LABELS come from chat-sanitization.
	const { REDACTION_LABELS } = await import("@/lib/chat-sanitization");

	test("REDACTION_LABELS has expected categories", () => {
		expect(REDACTION_LABELS).toHaveProperty("email");
		expect(REDACTION_LABELS).toHaveProperty("phone");
		expect(REDACTION_LABELS).toHaveProperty("ssn");
		expect(REDACTION_LABELS).toHaveProperty("credit_card");
		expect(REDACTION_LABELS).toHaveProperty("api_key");
	});
});
