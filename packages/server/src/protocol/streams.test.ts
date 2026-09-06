import { describe, expect, test } from "vitest";
import { SeqNumSchema } from "./streams";

describe("sequence position validation", () => {
	test("rejects malformed and out-of-range input without throwing", () => {
		for (const input of ["invalid", "", "1.5", "-1", "01", " 1", "18446744073709551616", "9".repeat(1000)]) {
			expect(SeqNumSchema.safeParse(input).success).toBe(false);
		}
	});

	test("preserves exact unsigned 64-bit positions", () => {
		for (const input of ["0", "9007199254740993", "18446744073709551615"]) {
			expect(SeqNumSchema.parse(input)).toBe(input);
		}
	});
});
