import { describe, expect, test } from "bun:test";
import { createPiiReport } from "./detect";
import { DEFAULT_PII_MODES, PII_CATEGORIES } from "./policy";
import { contentDigest, InvalidPiiReport, readPiiReport, redactPiiSpans } from "./protocol";

describe("client detection reports", () => {
	test("retains deterministic categories, Luhn validation and established placeholders", async () => {
		const text = "😊 Email alice@example.com or use card 4242 4242 4242 4242";
		const report = await createPiiReport(text, []);
		const spans = await readPiiReport(text, report);
		expect(spans.map((span) => [span.category, span.value])).toEqual([
			["email", "alice@example.com"],
			["credit_card", "4242 4242 4242 4242"],
		]);
		expect(spans[0]?.start).toBe(11);
		expect(
			redactPiiSpans(
				text,
				spans,
				PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact"),
			),
		).toBe("😊 Email [redacted email] or use card [redacted card]");
		expect(
			(await createPiiReport("Reference 4242 4242 4242 4241", [])).spans.filter(
				(span) => span.category === "credit_card",
			),
		).toEqual([]);
	});

	test("does not retain the removed heuristic detector for model categories", async () => {
		expect((await createPiiReport("Name: Alice Smith, 42 Main Street, 2026-09-20", [])).spans).toEqual([]);
	});

	test("rejects changed content, unsupported versions, invalid bounds and split UTF-8", async () => {
		const text = "😊 email";
		const report = await createPiiReport(text, [{ category: "person", start: 5, end: 10 }]);
		await expect(readPiiReport(`${text}!`, report)).rejects.toBeInstanceOf(InvalidPiiReport);

		for (const [start, end] of [
			[0, 2],
			[2, 4],
			[4, 4],
			[5, 100],
		] as const)
			await expect(
				readPiiReport(text, { ...report, spans: [{ category: "person", start, end }] }),
			).rejects.toBeInstanceOf(InvalidPiiReport);
		// SAFETY: Deliberately invalid wire data verifies runtime validation beyond static typing.
		await expect(readPiiReport(text, { ...report, v: 2 } as never)).rejects.toBeInstanceOf(InvalidPiiReport);
	});

	test("validates metadata without searching the text again", async () => {
		const content = "unreported@example.com";
		const spans = await readPiiReport(content, { v: 1, sha256: await contentDigest(content), spans: [] });
		expect(spans).toEqual([]);
		expect(redactPiiSpans(content, spans, ["email"])).toBe(content);
	});

	test("deduplicates reports while preserving repeated values and overlapping categories", async () => {
		const text = "alice@example.com alice@example.com";
		const span = { category: "person" as const, start: 0, end: 5 };
		const report = await createPiiReport(text, [span, span]);
		expect(report.spans).toHaveLength(3);
		expect(redactPiiSpans(text, report.spans, ["email", "person"])).toBe("[redacted email] [redacted email]");
		expect(redactPiiSpans(text, report.spans, ["person"])).toBe("[redacted person]@example.com alice@example.com");
	});

	test("preserves literal BOM bytes and rejects malformed Unicode instead of changing content", async () => {
		const text = "\ufeffalice@example.com";
		const report = await createPiiReport(text, []);
		expect(redactPiiSpans(text, report.spans, ["email"])).toBe("\ufeff[redacted email]");
		await expect(createPiiReport("broken\ud800", [])).rejects.toBeInstanceOf(InvalidPiiReport);
	});

	test("keeps reveal tokens opaque while retaining detected text on either side", async () => {
		const token = "[[pii:9ae4f378-3fb3-414a-86b5-612345670001]]";
		const content = `before ${token} after`;
		const report = await createPiiReport(content, [{ category: "secret", start: 0, end: content.length }]);
		expect(report.spans).toEqual([
			{ category: "secret", start: 0, end: 7 },
			{ category: "secret", start: 7 + token.length, end: content.length },
		]);
		expect(redactPiiSpans(content, report.spans, ["secret", "credit_card"])).toBe(
			`[redacted secret]${token}[redacted secret]`,
		);
		const unicode = `😊 ${token}`;
		expect((await createPiiReport(unicode, [{ category: "secret", start: 11, end: 47 }])).spans).toEqual([]);
	});
});
