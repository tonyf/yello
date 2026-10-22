import { expect, test } from "vitest";
import { withReauthentication } from "./reauthentication";

test("adds the fresh-session flag only when reauthenticating", () => {
	expect(withReauthentication("/auth/sign-in?redirectTo=%2Fdashboard", true)).toBe(
		"/auth/sign-in?redirectTo=%2Fdashboard&reauthenticate=true",
	);
	expect(withReauthentication("/auth/sign-in", true)).toBe("/auth/sign-in?reauthenticate=true");
	expect(withReauthentication("/auth/sign-in", false)).toBe("/auth/sign-in");
});
