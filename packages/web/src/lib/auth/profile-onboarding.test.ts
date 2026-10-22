import { describe, expect, test } from "vitest";
import { needsProfile, onboardingURL, profileDestination, profileNextURL } from "./profile-onboarding";

describe("profile onboarding", () => {
	test("requires both name and username", () => {
		expect(needsProfile({ name: "", username: "alice" })).toBe(true);
		expect(needsProfile({ name: "Alice", username: null })).toBe(true);
		expect(needsProfile({ name: "  ", username: "alice" })).toBe(true);
		expect(needsProfile({ name: "Alice", username: "alice" })).toBe(false);
	});
	test("preserves callback queries through onboarding", () => {
		const target = "/api/auth/callback?code=123&state=abc";
		expect(new URL(onboardingURL(target), "https://yello.test").searchParams.get("redirectTo")).toBe(target);
		expect(profileDestination(target, "https://yello.test")).toBe(target);
	});
	test.each([
		undefined,
		"/onboarding",
		"/onboarding?redirectTo=/onboarding",
		"//evil.test",
		"https://evil.test",
		"javascript:alert(1)",
	])("uses a safe fallback for %s", (target) => {
		expect(profileDestination(target, "https://yello.test")).toBe("/dashboard/agents");
	});
});

test("offers CLI installation after a profile is saved", () => {
	expect(profileNextURL("/invitations/abc", "https://yello.test")).toBe(
		"/onboarding?redirectTo=%2Finvitations%2Fabc&step=cli",
	);
});

test.each([
	"/device/authorize?user_code=123",
	"/device/approve?code=abc",
	"/auth/redirect?redirectTo=%2Fdevice%2Fauthorize%3Fuser_code%3D123",
])("continues an existing CLI flow: %s", (destination) => {
	expect(profileNextURL(destination, "https://yello.test")).toBe(destination);
});

test("connects through a shared link before asking about CLI setup", () => {
	expect(profileNextURL("/c/abc123", "https://yello.test")).toBe("/c/abc123");
});
