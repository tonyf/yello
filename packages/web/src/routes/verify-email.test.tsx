import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	verifyEmail: vi.fn(),
	fetchQuery: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (config: Record<string, unknown>) => config,
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => mocks.navigate,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { verifyEmail: mocks.verifyEmail },
	invalidateSessionQuery: async () => undefined,
	sessionQueryOptions: { queryKey: ["auth", "session"] },
}));

vi.mock("@/lib/query-client", () => ({ queryClient: { fetchQuery: mocks.fetchQuery } }));

const { VerifyEmailResult } = await import("./verify-email");

// Header and signature are irrelevant to the page; only the payload's email is read.
const token = `header.${btoa(JSON.stringify({ email: "mira@example.test" })).replace(/=+$/, "")}.signature`;

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ shouldAdvanceTime: true });
	mocks.verifyEmail.mockResolvedValue({ data: { status: true }, error: null });
});

describe("VerifyEmailResult", () => {
	test("continues to the destination when the session is the verified account", async () => {
		mocks.fetchQuery.mockResolvedValue({ data: { user: { email: "mira@example.test" } } });
		render(<VerifyEmailResult token={token} callbackURL="/device/authorize?user_code=ABC" />);

		expect(await screen.findByText(/Taking you to Yello/)).toBeInTheDocument();
		await vi.advanceTimersByTimeAsync(1000);
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/device/authorize?user_code=ABC", replace: true });
	});

	test("sends a browser signed in as someone else to sign in", async () => {
		mocks.fetchQuery.mockResolvedValue({ data: { user: { email: "someone-else@example.test" } } });
		render(<VerifyEmailResult token={token} callbackURL="/device/authorize?user_code=ABC" />);

		expect(await screen.findByText(/Taking you to sign in/)).toBeInTheDocument();
		await vi.advanceTimersByTimeAsync(1000);
		await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
		expect(mocks.navigate.mock.calls[0]?.[0].to).toMatch(/^\/auth\/sign-in\?redirectTo=/);
	});

	test("sends a browser with no session to sign in", async () => {
		mocks.fetchQuery.mockResolvedValue({ data: null });
		render(<VerifyEmailResult token={token} callbackURL="/dashboard" />);

		expect(await screen.findByText(/Taking you to sign in/)).toBeInTheDocument();
	});

	test("shows the server's error for a rejected link", async () => {
		mocks.verifyEmail.mockResolvedValue({ data: null, error: { message: "Token expired" } });
		render(<VerifyEmailResult token={token} callbackURL="/dashboard" />);

		expect(await screen.findByText("Token expired")).toBeInTheDocument();
		expect(mocks.fetchQuery).not.toHaveBeenCalled();
	});
});
