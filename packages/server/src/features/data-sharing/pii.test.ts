import { describe, expect, it } from "vitest";
import { detectPiiSpans, sanitizeChatMessageContent } from "./pii";

describe("PII detection", () => {
	it("keeps server-owned patterns and placeholders intact", () => {
		const result = sanitizeChatMessageContent("Email alice@example.com or use card 4242 4242 4242 4242");

		expect(result.sanitizedContent).toBe("Email [redacted email] or use card [redacted card]");
		expect(result.spans.map(({ category }) => category)).toEqual(["email", "credit_card"]);
	});

	it("does not classify a failing Luhn candidate as a credit card", () => {
		expect(detectPiiSpans("Reference 4242 4242 4242 4241", ["credit_card"])).toEqual([]);
	});
});
