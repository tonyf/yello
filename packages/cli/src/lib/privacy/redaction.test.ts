import { describe, expect, test } from "bun:test";
import { PrivacyCategory, PrivacyResponse, redactSpans } from "./redaction";

describe("local redaction", () => {
	test("uses UTF-8 byte offsets and preserves whitespace and Unicode", () => {
		const text = "Élodie 😊 <private>\n\t";
		const start = Buffer.byteLength("Élodie 😊 ");

		const result = redactSpans(
			text,
			{ protocol: 1, spans: [{ start, end: start + 9, label: "secret", score: 0.9 }] },
			PrivacyCategory.options,
		);

		expect(result.text).toBe("Élodie 😊 [redacted secret]\n\t");
		expect(result.redactions).toEqual([{ start, end: start + 9, category: "secret", score: 0.9 }]);
		expect(JSON.stringify(result)).not.toContain("<private>");
	});

	test("only redacts explicitly selected categories", () => {
		const response: PrivacyResponse = {
			protocol: 1,
			spans: [
				{ start: 0, end: 5, label: "private_person", score: 0.95 },
				{ start: 6, end: 9, label: "secret", score: 0.9 },
			],
		};

		expect(redactSpans("Alice key", response, ["secret"]).text).toBe("Alice [redacted secret]");
	});

	test.each([
		{ offsets: [{ start: 1, end: 2 }] }, // middle of é
		{ offsets: [{ start: 0, end: 1 }] },
		{ offsets: [{ start: 2, end: 99 }] },
		{ offsets: [{ start: 2, end: 2 }] },
		{
			offsets: [
				{ start: 0, end: 4 },
				{ start: 3, end: 5 },
			],
		},
	])("rejects invalid spans even when their category is unselected: %j", ({ offsets }) => {
		expect(() =>
			redactSpans("éabc", { protocol: 1, spans: offsets.map((span) => ({ ...span, label: "secret", score: 1 })) }, [
				"email",
			]),
		).toThrow("invalid spans");
	});

	test("rejects unknown labels and incompatible protocols instead of silently omitting detections", () => {
		expect(PrivacyResponse.safeParse({ protocol: 2, spans: [] }).success).toBe(false);
		expect(
			PrivacyResponse.safeParse({ protocol: 1, spans: [{ start: 0, end: 1, label: "unknown", score: 1 }] }).success,
		).toBe(false);
	});
});
