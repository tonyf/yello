import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";

const { checkSlugMock, createOrgMock, navigateMock } = vi.hoisted(() => ({
	checkSlugMock: vi.fn(),
	createOrgMock: vi.fn(),
	navigateMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useRouter: () => ({ navigate: navigateMock, invalidate: vi.fn() }),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		organization: {
			checkSlug: checkSlugMock,
			create: createOrgMock,
		},
		updateUser: vi.fn(),
		deleteUser: vi.fn(),
	},
}));

vi.mock("@/lib/queries", () => ({
	queryKeys: {
		scopes: { me: () => ["scopes", "me"] },
		organizations: { list: () => ["organization", "list"] },
	},
	useMeScopes: () => ({ data: { scopes: [] }, isPending: false, error: null }),
}));

function renderWithQueryClient(ui: React.ReactNode) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("CreateOrganizationDialog", () => {
	test("validates slug availability before creating and navigating to org settings", async () => {
		checkSlugMock.mockResolvedValue({ data: { status: true }, error: null });
		createOrgMock.mockResolvedValue({ data: { slug: "acme-labs" }, error: null });
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		renderWithQueryClient(
			<CreateOrganizationDialog open onOpenChange={vi.fn()}>
				<button type="button">Create organization</button>
			</CreateOrganizationDialog>,
		);

		await user.type(screen.getByLabelText("Name"), "Acme Labs");

		await waitFor(() => {
			expect(checkSlugMock).toHaveBeenCalledWith({ slug: "acme-labs" });
		});
		expect(await screen.findByText("@acme-labs is available.")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /^Create organization$/i }));

		await waitFor(() => {
			expect(createOrgMock).toHaveBeenCalledWith({
				name: "Acme Labs",
				slug: "acme-labs",
				keepCurrentActiveOrganization: true,
			});
		});
		expect(navigateMock).toHaveBeenCalledWith({
			to: "/dashboard/settings/organizations/$slug",
			params: { slug: "acme-labs" },
			hash: "billing",
		});
	});
});
