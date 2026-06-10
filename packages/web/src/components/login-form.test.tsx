import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LoginForm } from "@/components/login-form";

// The real authClient routes requests through the sentinel plugin (proof-of-work,
// identify pings), which makes stubbing global fetch unreliable. Mocking the
// client module asserts the exact calls the component makes.
const { requestPasswordResetMock, signInEmailMock } = vi.hoisted(() => ({
	requestPasswordResetMock: vi.fn(),
	signInEmailMock: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		requestPasswordReset: requestPasswordResetMock,
		sendVerificationEmail: vi.fn(),
		signIn: { email: signInEmailMock },
	},
}));

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ navigate: vi.fn() }),
}));

afterEach(() => {
	requestPasswordResetMock.mockReset();
	signInEmailMock.mockReset();
});

describe("LoginForm forgot password", () => {
	test("clicking 'Forgot your password?' shows the reset form", async () => {
		const user = userEvent.setup();
		render(<LoginForm />);

		await user.click(screen.getByRole("button", { name: /forgot your password/i }));

		expect(screen.getByText("Reset your password")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /send reset link/i })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /back to login/i })).toBeInTheDocument();
	});

	test("prefills the reset email from the login email field", async () => {
		const user = userEvent.setup();
		render(<LoginForm />);

		await user.type(screen.getByLabelText("Email"), "tony@example.com");
		await user.click(screen.getByRole("button", { name: /forgot your password/i }));

		expect(screen.getByLabelText("Email")).toHaveValue("tony@example.com");
	});

	test("submitting calls requestPasswordReset and shows the generic confirmation", async () => {
		requestPasswordResetMock.mockResolvedValue({ data: { status: true }, error: null });

		const user = userEvent.setup();
		render(<LoginForm />);

		await user.click(screen.getByRole("button", { name: /forgot your password/i }));
		await user.type(screen.getByLabelText("Email"), "tony@example.com");
		await user.click(screen.getByRole("button", { name: /send reset link/i }));

		await waitFor(() => {
			expect(requestPasswordResetMock).toHaveBeenCalledWith({
				email: "tony@example.com",
				redirectTo: "/reset-password",
			});
		});
		expect(
			await screen.findByText("If an account exists for that email, we sent a password reset link."),
		).toBeInTheDocument();
	});

	test("shows an error when the reset request fails", async () => {
		requestPasswordResetMock.mockResolvedValue({ data: null, error: { message: "Network error" } });

		const user = userEvent.setup();
		render(<LoginForm />);

		await user.click(screen.getByRole("button", { name: /forgot your password/i }));
		await user.type(screen.getByLabelText("Email"), "tony@example.com");
		await user.click(screen.getByRole("button", { name: /send reset link/i }));

		expect(await screen.findByText("Network error")).toBeInTheDocument();
		expect(screen.queryByText(/we sent a password reset link/i)).not.toBeInTheDocument();
	});

	test("'Back to login' returns to the login form", async () => {
		const user = userEvent.setup();
		render(<LoginForm />);

		await user.click(screen.getByRole("button", { name: /forgot your password/i }));
		await user.click(screen.getByRole("button", { name: /back to login/i }));

		expect(screen.getByText("Login to your account")).toBeInTheDocument();
	});
});
