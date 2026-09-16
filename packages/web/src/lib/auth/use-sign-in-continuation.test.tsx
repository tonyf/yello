import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), redirectTo: "/invitations/invite-123" }));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		basePaths: { auth: "/auth" },
		navigate: mocks.navigate,
		redirectTo: mocks.redirectTo,
		plugins: [{ id: "twoFactor", viewPaths: { auth: { twoFactor: "two-factor" } } }],
	}),
}));

import { useSignInContinuation } from "./use-sign-in-continuation";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.redirectTo = "/invitations/invite-123";
	sessionStorage.clear();
});

test("routes a new account through profile onboarding", () => {
	const { result } = renderHook(useSignInContinuation);
	result.current({ user: { name: "", username: null } });
	expect(mocks.navigate).toHaveBeenCalledWith({ to: "/onboarding?redirectTo=%2Finvitations%2Finvite-123" });
});

test("continues directly for a completed profile", () => {
	const { result } = renderHook(useSignInContinuation);
	result.current({ user: { name: "Alice", username: "alice" } });
	expect(mocks.navigate).toHaveBeenCalledWith({ to: "/invitations/invite-123" });
});

test("completes two-factor authentication before onboarding", () => {
	const { result } = renderHook(useSignInContinuation);
	result.current({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
	expect(mocks.navigate).toHaveBeenCalledWith({ to: "/auth/two-factor?redirectTo=%2Finvitations%2Finvite-123" });
});

test("returns to the complete device approval URL after signing in again", () => {
	mocks.redirectTo = "/device/approve?agent_id=agent-1&code=ABCD-1234&profile=friends";
	const { result } = renderHook(useSignInContinuation);
	result.current({ user: { name: "Alice", username: "alice" } });
	expect(mocks.navigate).toHaveBeenCalledWith({ to: mocks.redirectTo });
});
