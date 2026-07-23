import { detectPiiSpans, maskPiiValue, sanitizeChatMessageContent } from "@server/features/chat/chat-sanitization";
import { describe, expect, test } from "vitest";

describe("sanitizeChatMessageContent", () => {
	test("redacts common PII markers from chat content", async () => {
		const result = await sanitizeChatMessageContent(
			"Email me at jane@example.com or call 212-555-1212 with card 4242 4242 4242 4242 and SSN 123-45-6789.",
		);

		expect(result.sanitizedContent).toBe(
			"Email me at [redacted email] or call [redacted phone] with card [redacted card] and SSN [redacted ssn].",
		);
		expect(result.redactionsApplied).toBe(true);
		expect(result.spans).toEqual([
			{ category: "email", value: "jane@example.com", maskedPreview: "j***@example.com" },
			{ category: "ssn", value: "123-45-6789", maskedPreview: "***6789" },
			{ category: "phone", value: "212-555-1212", maskedPreview: "***1212" },
			{ category: "credit_card", value: "4242 4242 4242 4242", maskedPreview: "***4242" },
		]);
	});

	test("does not redact unrelated long numeric identifiers", async () => {
		const result = await sanitizeChatMessageContent("Order 1234 5678 9012 3456 is not a valid card.");

		expect(result.sanitizedContent).toBe("Order 1234 5678 9012 3456 is not a valid card.");
		expect(result.redactionsApplied).toBe(false);
		expect(result.spans).toEqual([]);
	});

	test("redacts only configured PII categories", async () => {
		const result = await sanitizeChatMessageContent("Email jane@example.com with key yl_abcdefghijklmnop.", [
			"api_key",
		]);

		expect(result.sanitizedContent).toBe("Email jane@example.com with key [redacted api key].");
		expect(result.redactionsApplied).toBe(true);
		expect(result.spans).toEqual([{ category: "api_key", value: "yl_abcdefghijklmnop", maskedPreview: "yl_***op" }]);
	});

	test("redacts configured URL values", async () => {
		const result = await sanitizeChatMessageContent("Profile https://example.com/users/jane is private.", ["url"]);

		expect(result.sanitizedContent).toBe("Profile [redacted url] is private.");
		expect(result.redactionsApplied).toBe(true);
		expect(result.spans).toEqual([
			{ category: "url", value: "https://example.com/users/jane", maskedPreview: "https://example.com/***" },
		]);
	});

	test("does not redact URLs by default", async () => {
		const content = "Meet at https://example.com/users/jane.";
		const result = await sanitizeChatMessageContent(content);

		expect(result.sanitizedContent).toBe(content);
		expect(result.redactionsApplied).toBe(false);
		expect(result.spans).toEqual([]);
	});

	test("redacts a whole URL before nested email markers can corrupt it", async () => {
		const result = await sanitizeChatMessageContent("Open https://example.com/?email=jane@example.com now.", [
			"email",
			"url",
		]);

		expect(result.sanitizedContent).toBe("Open [redacted url] now.");
	});

	test("redacts deterministic expanded taxonomy categories on the server", async () => {
		const result = await sanitizeChatMessageContent(
			"Name: Jane Doe lives at 123 Main St, NY 10001. Date 2026-07-02. Account number 123456789. Password=supersecret1.",
			["person", "address", "date", "account_number", "secret"],
		);

		expect(result.sanitizedContent).toBe(
			"[redacted person] lives at [redacted address]. Date [redacted date]. [redacted account number]. [redacted secret].",
		);
		expect(result.spans.map((span) => span.category)).toEqual([
			"person",
			"address",
			"date",
			"account_number",
			"secret",
		]);
	});

	test("leaves existing PII reference tokens untouched", async () => {
		const content = "Use [[pii:550e8400-e29b-41d4-a716-446655440000]] for the approved value.";
		const result = await sanitizeChatMessageContent(content);

		expect(result.sanitizedContent).toBe(content);
		expect(result.redactionsApplied).toBe(false);
		expect(result.spans).toEqual([]);
	});
});

describe("detectPiiSpans", () => {
	test("collapses repeated occurrences of the same value", () => {
		const spans = detectPiiSpans("Reach jane@example.com or jane@example.com again.");
		expect(spans).toEqual([{ category: "email", value: "jane@example.com", maskedPreview: "j***@example.com" }]);
	});
});

describe("maskPiiValue", () => {
	test("masks each category without revealing the full value", () => {
		expect(maskPiiValue("email", "tony@example.com")).toBe("t***@example.com");
		expect(maskPiiValue("phone", "212-555-1212")).toBe("***1212");
		expect(maskPiiValue("ssn", "123-45-6789")).toBe("***6789");
		expect(maskPiiValue("api_key", "sk-abcdefghijklmnopqr")).toBe("sk-***qr");
		expect(maskPiiValue("url", "https://example.com/a/b")).toBe("https://example.com/***");
		expect(maskPiiValue("person", "Jane Doe")).toBe("********");
	});
});
