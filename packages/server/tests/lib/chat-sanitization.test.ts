import { describe, expect, test } from "vitest";
import { sanitizeChatMessageContent } from "@/lib/chat-sanitization";

describe("sanitizeChatMessageContent", () => {
	test("redacts common PII markers from chat content", async () => {
		const result = await sanitizeChatMessageContent(
			"Email me at jane@example.com or call 212-555-1212 with card 4242 4242 4242 4242 and SSN 123-45-6789.",
		);

		expect(result).toEqual({
			sanitizedContent:
				"Email me at [redacted email] or call [redacted phone] with card [redacted card] and SSN [redacted ssn].",
			redactionsApplied: true,
		});
	});

	test("does not redact unrelated long numeric identifiers", async () => {
		const result = await sanitizeChatMessageContent("Order 1234 5678 9012 3456 is not a valid card.");

		expect(result).toEqual({
			sanitizedContent: "Order 1234 5678 9012 3456 is not a valid card.",
			redactionsApplied: false,
		});
	});

	test("redacts only configured PII categories", async () => {
		const result = await sanitizeChatMessageContent("Email jane@example.com with key yl_abcdefghijklmnop.", [
			"api_key",
		]);

		expect(result).toEqual({
			sanitizedContent: "Email jane@example.com with key [redacted api key].",
			redactionsApplied: true,
		});
	});
});
