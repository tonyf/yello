import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SignoutPage } from "@/routes/-sign-out-page";

const mocks = vi.hoisted(() => ({
	clear: vi.fn(),
	navigate: vi.fn(),
	signOut: vi.fn(),
	queryClient: { clear: vi.fn() },
}));

vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => mocks.queryClient }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (config: Record<string, unknown>) => config,
	useNavigate: () => mocks.navigate,
}));

vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.queryClient.clear = mocks.clear;
	mocks.navigate.mockResolvedValue(undefined);
});

describe("SignoutPage", () => {
	test("shows a retry action without clearing private cache when sign out fails", async () => {
		mocks.signOut.mockResolvedValueOnce({ data: null, error: { message: "Unable to reach session service" } });
		render(<SignoutPage />);

		expect(await screen.findByText("Unable to reach session service")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
		expect(mocks.clear).not.toHaveBeenCalled();
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	test("retries and clears viewer data only after a confirmed success", async () => {
		mocks.signOut
			.mockResolvedValueOnce({ data: null, error: { message: "Temporary failure" } })
			.mockResolvedValueOnce({ data: { success: true }, error: null });
		const user = userEvent.setup();
		render(<SignoutPage />);

		await user.click(await screen.findByRole("button", { name: "Try again" }));

		await waitFor(() => expect(mocks.clear).toHaveBeenCalledTimes(1));
		expect(mocks.signOut).toHaveBeenCalledTimes(2);
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
	});
});
