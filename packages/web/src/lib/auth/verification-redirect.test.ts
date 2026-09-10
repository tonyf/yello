import { expect, test } from "vitest";
import { verificationSignInURL } from "./verification-redirect";

test.each([undefined, "/", "/sign-in", "/auth/sign-in", "https://evil.test", "//evil.test", "/verify-email?token=old"])(
	"finishes verification at sign-in for %s",
	(callback) => {
		expect(verificationSignInURL(callback, "https://yello.test")).toBe("/auth/sign-in");
	},
);

test.each(["/dashboard", "/invitations/123", "/device/authorize?user_code=ABC", "https://yello.test/dashboard"])(
	"preserves the destination after sign-in: %s",
	(callback) => {
		const result = new URL(verificationSignInURL(callback, "https://yello.test"), "https://yello.test");
		expect(result.pathname).toBe("/auth/sign-in");
		const destination = new URL(callback, "https://yello.test");
		expect(result.searchParams.get("redirectTo")).toBe(destination.pathname + destination.search);
	},
);

test("does not nest an existing sign-in callback", () => {
	expect(verificationSignInURL("/auth/sign-in?redirectTo=%2Finvitations%2F123", "https://yello.test")).toBe(
		"/auth/sign-in?redirectTo=%2Finvitations%2F123",
	);
});
