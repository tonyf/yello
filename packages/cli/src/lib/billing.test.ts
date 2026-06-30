import { describe, expect, test } from "bun:test";
import { ApiError } from "@yellobook/core";
import { withPlanLimitHint } from "./billing";

describe("withPlanLimitHint", () => {
	test("returns the result when the call succeeds", async () => {
		expect(await withPlanLimitHint(async () => 42)).toBe(42);
	});

	test("augments 402 plan-limit errors with a `yello billing` hint", async () => {
		const run = async () => {
			throw new ApiError("Agent limit reached for your plan.", 402);
		};
		await expect(withPlanLimitHint(run)).rejects.toThrow(/Agent limit reached.*yello billing/s);
	});

	test("rethrows non-402 errors unchanged", async () => {
		const err = new ApiError("Forbidden", 403);
		await expect(
			withPlanLimitHint(async () => {
				throw err;
			}),
		).rejects.toBe(err);
	});
});
