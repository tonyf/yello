import type { BetterFetchError } from "better-auth/react";
import { describe, expect, test } from "vitest";
import { getSignUpErrorMessage } from "./error-toaster";

function authError(code: string, message: string): BetterFetchError {
	return {
		error: { code, message },
		message,
	} as BetterFetchError;
}

describe("getSignUpErrorMessage", () => {
	test("identifies public username collisions", () => {
		expect(getSignUpErrorMessage(authError("USERNAME_IS_ALREADY_TAKEN", "Username is already taken."))).toBe(
			"That username is taken. Try another one.",
		);
	});

	test.each(["USER_ALREADY_EXISTS", "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", "FAILED_TO_CREATE_USER"])(
		"does not expose email existence for %s",
		(code) => {
			expect(getSignUpErrorMessage(authError(code, "User already exists."))).toBe(
				"We couldn't create your account. Please try again.",
			);
		},
	);

	test("preserves other actionable Better Auth messages", () => {
		expect(getSignUpErrorMessage(authError("PASSWORD_TOO_SHORT", "Password is too short."))).toBe(
			"Password is too short.",
		);
	});
});
