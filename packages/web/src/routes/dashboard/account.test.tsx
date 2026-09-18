import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";

const { checkSlugMock, createOrgMock, navigateMock, setActiveMock, accessMock, refetchCustomerMock } = vi.hoisted(
	() => ({
		setActiveMock: vi.fn(),
		refetchCustomerMock: vi.fn(),
		accessMock: {
			data: { configured: true, available: true, allowed: true, requiredPlanId: "org" },
			isError: false,
			isPending: false,
			refetch: vi.fn(),
		},
		checkSlugMock: vi.fn(),
		createOrgMock: vi.fn(),
		navigateMock: vi.fn(),
	}),
);

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useRouter: () => ({ navigate: navigateMock, invalidate: vi.fn() }),
}));

vi.mock("autumn-js/react", () => ({ useCustomer: () => ({ refetch: refetchCustomerMock }) }));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({ data: { user: { id: "viewer-1" }, session: { activeOrganizationId: "org-other" } } }),
		organization: {
			setActive: setActiveMock,
			checkSlug: checkSlugMock,
			create: createOrgMock,
		},
		updateUser: vi.fn(),
		deleteUser: vi.fn(),
	},
}));

vi.mock("@/lib/queries", () => ({
	useOrganizationCreationAccess: () => accessMock,
	queryKeys: {
		billing: { all: () => ["billing"] },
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
	beforeEach(() => {
		vi.clearAllMocks();
		setActiveMock.mockResolvedValue({});
		refetchCustomerMock.mockResolvedValue({});
		accessMock.data = { configured: true, available: true, allowed: true, requiredPlanId: "org" };
		accessMock.isError = false;
		accessMock.isPending = false;
	});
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
	test.each(["Free", "Standard"])(
		"denies %s creation and opens personal billing from an active organization",
		async () => {
			accessMock.data.allowed = false;
			const user = userEvent.setup({ pointerEventsCheck: 0 });
			renderWithQueryClient(
				<CreateOrganizationDialog open onOpenChange={vi.fn()}>
					<span />
				</CreateOrganizationDialog>,
			);
			expect(screen.getByRole("button", { name: /^Create organization$/ })).toBeDisabled();
			await user.click(screen.getByRole("button", { name: "View personal plans" }));
			expect(setActiveMock).toHaveBeenCalledWith({ organizationId: null });
			expect(refetchCustomerMock).toHaveBeenCalledWith({ throwOnError: true });
			expect(setActiveMock.mock.invocationCallOrder[0]).toBeLessThan(
				refetchCustomerMock.mock.invocationCallOrder[0] ?? 0,
			);
			expect(refetchCustomerMock.mock.invocationCallOrder[0]).toBeLessThan(
				navigateMock.mock.invocationCallOrder[0] ?? 0,
			);
			expect(navigateMock).toHaveBeenCalledWith({ to: "/dashboard/settings/$view", params: { view: "billing" } });
			expect(createOrgMock).not.toHaveBeenCalled();
		},
	);

	test.each(["provider", "network"])("denies creation on a %s outage even with cached permission", (failure) => {
		accessMock.data.available = failure !== "provider";
		accessMock.isError = failure === "network";
		renderWithQueryClient(
			<CreateOrganizationDialog open onOpenChange={vi.fn()}>
				<span />
			</CreateOrganizationDialog>,
		);
		expect(screen.getByRole("button", { name: /^Create organization$/ })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "View personal plans" })).not.toBeInTheDocument();
	});

	test("does not navigate when switching to personal billing fails", async () => {
		accessMock.data.allowed = false;
		setActiveMock.mockResolvedValue({ error: { message: "Scope switch failed" } });
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<CreateOrganizationDialog open onOpenChange={vi.fn()}>
				<span />
			</CreateOrganizationDialog>,
		);
		await user.click(screen.getByRole("button", { name: "View personal plans" }));
		expect(screen.getByText("Scope switch failed")).toBeInTheDocument();
		expect(navigateMock).not.toHaveBeenCalled();
	});
	test("does not navigate with stale organization billing if the personal customer refresh fails", async () => {
		accessMock.data.allowed = false;
		refetchCustomerMock.mockRejectedValue(new Error("Personal billing unavailable"));
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<CreateOrganizationDialog open onOpenChange={vi.fn()}>
				<span />
			</CreateOrganizationDialog>,
		);
		await user.click(screen.getByRole("button", { name: "View personal plans" }));
		expect(screen.getByText("Personal billing unavailable")).toBeInTheDocument();
		expect(navigateMock).not.toHaveBeenCalled();
	});
});
