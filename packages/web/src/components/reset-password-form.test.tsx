import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ResetPasswordForm } from "@/components/reset-password-form";

// The real authClient routes requests through the sentinel plugin (proof-of-work,
// identify pings), which makes stubbing global fetch unreliable. Mocking the
// client module asserts the exact calls the component makes.
const { resetPasswordMock } = vi.hoisted(() => ({
	resetPasswordMock: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		resetPassword: resetPasswordMock,
	},
}));

afterEach(() => {
	resetPasswordMock.mockReset();
});

describe("ResetPasswordForm", () => {
	test("shows the invalid-link message when there is no token", () => {
		render(<ResetPasswordForm />);

		expect(screen.getByText(/this reset link is invalid or has expired/i)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: /back to sign in/i })).toHaveAttribute("href", "/sign-in");
	});

	test("shows the invalid-link message when the callback reported an error", () => {
		render(<ResetPasswordForm token="tok-1" invalid />);

		expect(screen.getByText(/this reset link is invalid or has expired/i)).toBeInTheDocument();
	});

	test("submit calls resetPassword with the token and shows success", async () => {
		resetPasswordMock.mockResolvedValue({ data: { status: true }, error: null });

		const user = userEvent.setup();
		render(<ResetPasswordForm token="tok-1" />);

		await user.type(screen.getByLabelText("New Password"), "new-password-1");
		await user.type(screen.getByLabelText("Confirm Password"), "new-password-1");
		await user.click(screen.getByRole("button", { name: /reset password/i }));

		await waitFor(() => {
			expect(resetPasswordMock).toHaveBeenCalledWith({
				newPassword: "new-password-1",
				token: "tok-1",
			});
		});
		expect(await screen.findByText(/your password has been reset/i)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
	});

	test("mismatched passwords show an error without calling the client", async () => {
		const user = userEvent.setup();
		render(<ResetPasswordForm token="tok-1" />);

		await user.type(screen.getByLabelText("New Password"), "new-password-1");
		await user.type(screen.getByLabelText("Confirm Password"), "different-password");
		await user.click(screen.getByRole("button", { name: /reset password/i }));

		expect(await screen.findByText("Passwords do not match")).toBeInTheDocument();
		expect(resetPasswordMock).not.toHaveBeenCalled();
	});

	test("shows the server error when the token is rejected", async () => {
		resetPasswordMock.mockResolvedValue({ data: null, error: { message: "Invalid token" } });

		const user = userEvent.setup();
		render(<ResetPasswordForm token="tok-1" />);

		await user.type(screen.getByLabelText("New Password"), "new-password-1");
		await user.type(screen.getByLabelText("Confirm Password"), "new-password-1");
		await user.click(screen.getByRole("button", { name: /reset password/i }));

		expect(await screen.findByText("Invalid token")).toBeInTheDocument();
	});
});
