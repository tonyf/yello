import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	preview: vi.fn(),
	accept: vi.fn(),
	navigate: vi.fn(),
	success: vi.fn(),
	username: null as string | null,
	setup: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, params, search }: { children: React.ReactNode; params?: { path: string }; search?: object }) => (
		<a href={`/auth/${params?.path}?${new URLSearchParams(search as Record<string, string>)}`}>{children}</a>
	),
	useNavigate: () => mocks.navigate,
}));

vi.mock("sonner", () => ({ toast: { success: mocks.success, error: vi.fn() } }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: mocks.username ? { user: { username: mocks.username } } : null }) },
}));

vi.mock("@/lib/setup", () => ({
	loadSetupStatus: mocks.setup,
	isSetupComplete: (status: { done: boolean }) => status.done,
}));

class ApiError extends Error {
	constructor(readonly status: number) {
		super("failed");
	}
}

vi.mock("@/lib/api-client", () => ({
	ApiError,
	api: {
		"connect-link-previews": { ":token": { $get: mocks.preview } },
		"connect-links": { ":token": { accept: { $post: mocks.accept } } },
	},
	parseApiResponse: async (value: Promise<unknown>) => {
		const result = await value;

		if (result instanceof Error) throw result;

		return result;
	},
}));

vi.mock("@/lib/queries", () => ({ invalidateRelationshipQueries: async () => undefined }));

const { ConnectLinkPage } = await import("./-connect-link-page");

function renderPage(signedIn: boolean, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
	return render(
		<QueryClientProvider client={client}>
			<ConnectLinkPage token="abc" signedIn={signedIn} />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.preview.mockResolvedValue({ name: "Tony", username: "tony", image: null });
	mocks.username = null;
	mocks.setup.mockResolvedValue({ done: true });
});

describe("ConnectLinkPage", () => {
	test("asks a signed-out visitor to sign up and come back to the link", async () => {
		renderPage(false);

		expect(await screen.findByText("Tony wants to connect")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Sign up to connect" })).toHaveAttribute(
			"href",
			"/auth/sign-up?redirectTo=%2Fc%2Fabc",
		);
		expect(screen.queryByRole("button", { name: /Connect with/ })).not.toBeInTheDocument();
	});

	test("connects a signed-in visitor in one click", async () => {
		mocks.accept.mockResolvedValue({ peerUserId: "tony-id", alreadyConnected: false });
		renderPage(true);

		await userEvent.click(await screen.findByRole("button", { name: "Connect with Tony" }));

		await waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({
				to: "/dashboard/connections",
				search: { person: "tony-id" },
			}),
		);
		expect(mocks.success).toHaveBeenCalledWith("You and Tony are connected.");
	});

	test("sends someone with unfinished setup to the checklist after connecting", async () => {
		mocks.accept.mockResolvedValue({ peerUserId: "tony-id", alreadyConnected: false });
		mocks.setup.mockResolvedValue({ done: false });
		renderPage(true);

		await userEvent.click(await screen.findByRole("button", { name: "Connect with Tony" }));

		await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/activity" }));
	});

	test("explains a link that was reset", async () => {
		mocks.preview.mockResolvedValue(new ApiError(404));
		renderPage(false);

		expect(await screen.findByText("This link doesn't work anymore")).toBeInTheDocument();
	});

	test("drops the invitation when a refetch finds the link was reset", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		renderPage(false, client);
		expect(await screen.findByText("Tony wants to connect")).toBeInTheDocument();

		mocks.preview.mockResolvedValue(new ApiError(404));
		await client.refetchQueries();

		expect(await screen.findByText("This link doesn't work anymore")).toBeInTheDocument();
		expect(screen.queryByText("Tony wants to connect")).not.toBeInTheDocument();
	});

	test("doesn't blame the link for a rate limit or outage", async () => {
		mocks.preview.mockResolvedValue(new ApiError(429));
		renderPage(false);

		expect(await screen.findByText("Couldn't open this link")).toBeInTheDocument();
		expect(screen.queryByText("This link doesn't work anymore")).not.toBeInTheDocument();
	});

	test("recognizes the owner's own link", async () => {
		mocks.username = "tony";
		renderPage(true);

		expect(await screen.findByText("This is your connect link")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Connect with/ })).not.toBeInTheDocument();
	});
});
