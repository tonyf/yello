import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { OrgSwitcher } from "@/components/org-switcher";

const mocks = vi.hoisted(() => ({
	setActive: vi.fn(),
	setOpenMobile: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, onClick }: React.PropsWithChildren<{ onClick?: () => void }>) => (
		<a href="/" onClick={onClick}>
			{children}
		</a>
	),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		organization: { setActive: mocks.setActive },
		useSession: () => ({
			data: {
				session: { activeOrganizationId: "organization-1" },
				user: { name: "Alice", username: "alice" },
			},
		}),
	},
}));

vi.mock("@/lib/queries", () => ({
	useOrganizations: () => ({
		data: [{ id: "organization-1", name: "Acme", slug: "acme" }],
	}),
}));

vi.mock("@/components/organizations/create-organization-dialog", () => ({
	CreateOrganizationDialog: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

vi.mock("@/components/ui/sidebar", () => ({
	SidebarMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarMenuButton: ({ children }: React.PropsWithChildren) => <button type="button">{children}</button>,
	SidebarMenuItem: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	useSidebar: () => ({
		closeMobileSidebar: () => mocks.setOpenMobile(false),
		isMobile: true,
	}),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
	DropdownMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DropdownMenuGroup: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DropdownMenuItem: ({ children, onSelect }: React.PropsWithChildren<{ onSelect?: () => void }>) => (
		<button type="button" onClick={onSelect}>
			{children}
		</button>
	),
	DropdownMenuLabel: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	DropdownMenuSeparator: () => <hr />,
	DropdownMenuTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.setActive.mockResolvedValue({ data: {}, error: null });
});

describe("OrgSwitcher", () => {
	test("closes the mobile sidebar when the same-route organization link is selected", async () => {
		const user = userEvent.setup();
		render(<OrgSwitcher />);

		await user.click(screen.getByRole("link", { name: "Manage organizations" }));

		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});

	test("closes the mobile sidebar when the active scope is selected", async () => {
		const user = userEvent.setup();
		render(<OrgSwitcher />);

		await user.click(screen.getByRole("button", { name: "A Acme" }));

		expect(mocks.setActive).not.toHaveBeenCalled();
		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});

	test("closes the mobile sidebar after a successful scope change", async () => {
		const user = userEvent.setup();
		render(<OrgSwitcher />);

		await user.click(screen.getByRole("button", { name: /^Personal/ }));

		await waitFor(() => expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: null }));
		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});

	test("keeps the mobile sidebar open after a failed scope change", async () => {
		mocks.setActive.mockResolvedValue({ data: null, error: { message: "Could not switch" } });
		const user = userEvent.setup();
		render(<OrgSwitcher />);

		await user.click(screen.getByRole("button", { name: /^Personal/ }));

		await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Could not switch"));
		expect(mocks.setOpenMobile).not.toHaveBeenCalled();
	});
});
