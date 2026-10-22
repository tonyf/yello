import { expect, test } from "vitest";
import { verificationDestination } from "./verification-redirect";

test.each([undefined, "/", "/sign-in", "/auth/sign-in", "https://evil.test", "//evil.test", "/verify-email?token=old"])(
	"continues to the dashboard for %s",
	(callback) => {
		expect(verificationDestination(callback, "https://yello.test")).toBe("/dashboard");
	},
);

test.each(["/dashboard", "/invitations/123", "/device/authorize?user_code=ABC", "https://yello.test/dashboard"])(
	"continues to the sign-up destination: %s",
	(callback) => {
		const destination = new URL(callback, "https://yello.test");
		expect(verificationDestination(callback, "https://yello.test")).toBe(destination.pathname + destination.search);
	},
);

test("unwraps a sign-in callback to its destination", () => {
	expect(verificationDestination("/auth/sign-in?redirectTo=%2Finvitations%2F123", "https://yello.test")).toBe(
		"/invitations/123",
	);
});
