import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { ReauthenticationAction, ReauthenticationNotice } from "./reauthentication";

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	signOut: vi.fn(),
	pending: false,
}));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		authClient: {},
		basePaths: { auth: "/auth" },
		viewPaths: { auth: { signIn: "sign-in" } },
		navigate: mocks.navigate,
		localization: {
			settings: {
				reauthenticationTitle: "Sign in again",
				reauthenticationDescription: "Confirm your identity to continue.",
				reauthenticationAction: "Continue to sign in",
			},
		},
	}),
	useSignOut: () => ({ mutate: mocks.signOut, isPending: mocks.pending }),
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.pending = false;
	window.history.replaceState({}, "", "/dashboard/settings/security?tab=sessions");
});

test("waits for sign-out before navigating through sign-in with the return location", async () => {
	const user = userEvent.setup();
	const { rerender } = render(<ReauthenticationAction />);
	await user.click(screen.getByRole("button", { name: /Continue to sign in/ }));
	expect(mocks.signOut).toHaveBeenCalledOnce();
	expect(mocks.navigate).not.toHaveBeenCalled();
	mocks.pending = true;
	rerender(<ReauthenticationAction />);
	expect(screen.getByRole("button", { name: /Continue to sign in/ })).toBeDisabled();
	act(() => mocks.signOut.mock.calls[0][1].onSuccess());
	expect(mocks.navigate).toHaveBeenCalledWith({
		to: "/auth/sign-in?reauthenticate=true&redirectTo=%2Fdashboard%2Fsettings%2Fsecurity%3Ftab%3Dsessions",
	});
});

test("only shows the reauthentication notice for the marked sign-in flow", () => {
	const { rerender } = render(<ReauthenticationNotice />);
	expect(screen.queryByText("Confirm your identity to continue.")).not.toBeInTheDocument();
	window.history.replaceState({}, "", "/auth/sign-in?reauthenticate=true&redirectTo=%2Fdashboard");
	rerender(<ReauthenticationNotice />);
	expect(screen.getByText("Confirm your identity to continue.")).toBeVisible();
});
