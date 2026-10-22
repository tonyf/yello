import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	preview: vi.fn(),
	accept: vi.fn(),
	navigate: vi.fn(),
	success: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, params, search }: { children: React.ReactNode; params?: { path: string }; search?: object }) => (
		<a href={`/auth/${params?.path}?${new URLSearchParams(search as Record<string, string>)}`}>{children}</a>
	),
	useNavigate: () => mocks.navigate,
}));

vi.mock("sonner", () => ({ toast: { success: mocks.success, error: vi.fn() } }));

vi.mock("@/lib/api-client", () => ({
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

function renderPage(signedIn: boolean) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	return render(
		<QueryClientProvider client={client}>
			<ConnectLinkPage token="abc" signedIn={signedIn} />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.preview.mockResolvedValue({ name: "Tony", username: "tony", image: null });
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

	test("explains a link that was reset", async () => {
		mocks.preview.mockResolvedValue(new Error("This connect link doesn't work anymore."));
		renderPage(false);

		expect(await screen.findByText("This link doesn't work anymore")).toBeInTheDocument();
	});
});
