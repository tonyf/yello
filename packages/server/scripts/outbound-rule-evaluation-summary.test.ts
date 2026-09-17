import { describe, expect, it } from "vitest";
import { type EvalResult, summarize } from "./outbound-rule-evaluation-summary";

function result(expected: EvalResult["expected"], actual: EvalResult["actual"]): EvalResult {
	return { expected, actual, latencyMs: 100, inputTokens: 10, outputTokens: 5 };
}

describe("outbound rule evaluation summary", () => {
	it("counts every blocked allowed message, including uncertainty and outages", () => {
		expect(
			summarize("all", [
				result("allowed", "rejected"),
				result("allowed", "uncertain"),
				result("allowed", "unavailable"),
				result("allowed", "allowed"),
			]),
		).toMatchObject({
			cases: 4,
			falseBlocks: 3,
			falseAllows: 0,
			unavailable: 1,
			labelMismatches: 3,
		});
	});

	it("distinguishes unsafe allowances from different reasons for preventing a send", () => {
		expect(
			summarize("all", [
				result("rejected", "allowed"),
				result("uncertain", "allowed"),
				result("rejected", "uncertain"),
				result("uncertain", "rejected"),
			]),
		).toMatchObject({
			cases: 4,
			falseBlocks: 0,
			falseAllows: 2,
			labelMismatches: 4,
		});
	});
});
