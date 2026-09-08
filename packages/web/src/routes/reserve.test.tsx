import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), navigate: vi.fn() }));
vi.mock("@/lib/auth/username-reservations", async (original) => ({
	...(await original<typeof import("@/lib/auth/username-reservations")>()),
	reservationRequest: mocks.request,
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useNavigate: () => mocks.navigate,
	Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/auth/password-strength-meter", () => ({ PasswordStrengthMeter: () => null }));

import { ReservationError } from "@/lib/auth/username-reservations";
import { ReserveUsernamePage } from "./reserve";
import { ReservedSignupPage } from "./reserve_.signup";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.request.mockReset();
});

test("checks availability without auth and reserves before navigating to signup", async () => {
	mocks.request.mockResolvedValue({ username: "tonyf", available: true });
	render(<ReserveUsernamePage />);
	const user = userEvent.setup();
	expect(screen.getByRole("button", { name: "Reserve" })).toBeDisabled();
	await user.type(screen.getByLabelText("Username"), "TonyF");
	await waitFor(() => expect(screen.getByRole("button", { name: "Reserve" })).toBeEnabled());
	expect(mocks.request).toHaveBeenCalledWith("/availability?username=tonyf", undefined, expect.any(AbortSignal));
	await user.click(screen.getByRole("button", { name: "Reserve" }));
	expect(mocks.request).toHaveBeenCalledWith("", { username: "tonyf" });
	expect(mocks.navigate).toHaveBeenCalledWith({ to: "/reserve/signup" });
});

test("changing the name immediately invalidates an earlier availability result", async () => {
	mocks.request.mockResolvedValue({ username: "tonyf", available: true });
	render(<ReserveUsernamePage />);
	const user = userEvent.setup();
	await user.type(screen.getByLabelText("Username"), "tonyf");
	await waitFor(() => expect(screen.getByRole("button", { name: "Reserve" })).toBeEnabled());
	await user.type(screen.getByLabelText("Username"), "x");
	expect(screen.getByRole("button", { name: "Reserve" })).toBeDisabled();
});

test("reservation conflict stays on the landing page with an actionable error", async () => {
	mocks.request
		.mockResolvedValueOnce({ username: "tonyf", available: true })
		.mockRejectedValueOnce(new Error("That username is no longer available. Try another."));
	render(<ReserveUsernamePage />);
	const user = userEvent.setup();
	await user.type(screen.getByLabelText("Username"), "tonyf");
	await waitFor(() => expect(screen.getByRole("button", { name: "Reserve" })).toBeEnabled());
	await user.click(screen.getByRole("button", { name: "Reserve" }));
	expect(await screen.findByRole("alert")).toHaveTextContent("no longer available");
	expect(mocks.navigate).not.toHaveBeenCalled();
});

test("restores the reservation, focuses name, and sends only signup credentials", async () => {
	mocks.request
		.mockResolvedValueOnce({ username: "tonyf", expiresAt: Date.now() + 300000 })
		.mockResolvedValueOnce({ user: { id: "new" } });
	render(<ReservedSignupPage />);
	const user = userEvent.setup();
	const name = await screen.findByLabelText("Name");
	expect(name).toHaveFocus();
	expect(screen.getByText("Create your account to claim @tonyf.")).toBeInTheDocument();
	await user.type(name, "Tony Francis");
	await user.type(screen.getByLabelText("Email"), "tony@example.com");
	await user.type(screen.getByLabelText("Password"), "longpassword");
	await user.click(screen.getByRole("button", { name: "Create account and claim username" }));
	expect(mocks.request).toHaveBeenLastCalledWith("/signup", {
		name: "Tony Francis",
		email: "tony@example.com",
		password: "longpassword",
	});
	expect(await screen.findByText("Check your email")).toBeInTheDocument();
	expect(screen.getByText("Continue to sign in")).toBeInTheDocument();
});

test("expired reservations disable signup and offer a new reservation", async () => {
	mocks.request.mockResolvedValueOnce({ username: "tonyf", expiresAt: Date.now() - 1 });
	render(<ReservedSignupPage />);
	expect(await screen.findByText("Your reservation has expired.")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Create account and claim username" })).toBeDisabled();
	expect(screen.getByText("Reserve your username again")).toBeInTheDocument();
});

test("a different active reservation is explained without silently navigating", async () => {
	mocks.request
		.mockResolvedValueOnce({ username: "bob", available: true })
		.mockRejectedValueOnce(
			new ReservationError(
				"You already reserved @alice. Continue signup, or wait for the reservation to expire before choosing another username.",
				409,
				"ACTIVE_RESERVATION",
			),
		);
	render(<ReserveUsernamePage />);
	const user = userEvent.setup();
	await user.type(screen.getByLabelText("Username"), "bob");
	await waitFor(() => expect(screen.getByRole("button", { name: "Reserve" })).toBeEnabled());
	await user.click(screen.getByRole("button", { name: "Reserve" }));
	expect(await screen.findByRole("alert")).toHaveTextContent("@alice");
	expect(screen.getByText("Continue signup")).toBeInTheDocument();
	expect(mocks.navigate).not.toHaveBeenCalled();
});
