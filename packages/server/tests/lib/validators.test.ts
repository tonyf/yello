import { describe, expect, test } from "vitest";
import { validationHook } from "@/lib/validators";

function fakeContext() {
	return {
		json: (body: unknown, status?: number) => ({ body, status }),
	} as Parameters<typeof validationHook>[1];
}

describe("validationHook", () => {
	test("returns undefined on success", () => {
		const c = fakeContext();
		expect(validationHook({ success: true }, c)).toBeUndefined();
	});

	test("returns 400 with the first issue message on failure", () => {
		const c = fakeContext();
		const result = validationHook(
			{ success: false, issues: [{ message: "Field required" }, { message: "Too short" }] },
			c,
		) as unknown as { body: { error: string }; status: number };
		expect(result.status).toBe(400);
		expect(result.body.error).toBe("Field required");
	});

	test("returns generic message when issues array is empty", () => {
		const c = fakeContext();
		const result = validationHook({ success: false, issues: [] }, c) as unknown as {
			body: { error: string };
			status: number;
		};
		expect(result.status).toBe(400);
		expect(result.body.error).toBe("Validation failed");
	});

	test("returns generic message when issues is undefined", () => {
		const c = fakeContext();
		const result = validationHook({ success: false }, c) as unknown as {
			body: { error: string };
			status: number;
		};
		expect(result.status).toBe(400);
		expect(result.body.error).toBe("Validation failed");
	});
});
