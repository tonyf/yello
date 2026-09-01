import { describe, expect, test } from "vitest";
import { extractPiiRevealTokenIds } from "./pii";

describe("PII protocol", () => {
	test("extracts distinct reveal token ids", () => {
		const first = "00000000-0000-4000-8000-000000000001";
		const second = "00000000-0000-4000-8000-000000000002";
		expect(extractPiiRevealTokenIds(`[[pii:${first}]] [[pii:${first}]] [[pii:${second}]]`)).toEqual([first, second]);
	});
});
