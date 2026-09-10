import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AppSidebar } from "@/components/app-sidebar";

const mocks = vi.hoisted(() => ({
	locationHref: "/dashboard/agents",
	setOpenMobile: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, onClick, to }: React.PropsWithChildren<{ onClick?: () => void; to: string }>) => (
		<a
			href={to}
			onClick={(event) => {
				event.preventDefault();
				onClick?.();
			}}
		>
			{children}
		</a>
	),
	useMatchRoute: () => () => false,
	useRouterState: ({ select }: { select: (state: { location: { href: string } }) => string }) =>
		select({ location: { href: mocks.locationHref } }),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({ data: null }),
	},
}));

vi.mock("@/components/nav-user", () => ({ NavUser: () => null }));

vi.mock("@/components/org-switcher", () => ({ OrgSwitcher: () => null }));

vi.mock("@/components/ui/sidebar", () => ({
	Sidebar: ({ children }: React.PropsWithChildren) => <aside>{children}</aside>,
	SidebarContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarFooter: ({ children }: React.PropsWithChildren) => <footer>{children}</footer>,
	SidebarGroup: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarGroupContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarGroupLabel: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarHeader: ({ children }: React.PropsWithChildren) => <header>{children}</header>,
	SidebarMenu: ({ children }: React.PropsWithChildren) => <ul>{children}</ul>,
	SidebarMenuButton: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
	SidebarMenuItem: ({ children }: React.PropsWithChildren) => <li>{children}</li>,
	SidebarRail: () => null,
	useSidebar: () => ({
		closeMobileSidebar: () => mocks.setOpenMobile(false),
		setOpenMobile: mocks.setOpenMobile,
	}),
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.locationHref = "/dashboard/agents";
});

describe("AppSidebar", () => {
	test("consolidates connection workflows under Connections", () => {
		render(<AppSidebar />);

		expect(screen.getByRole("link", { name: "Connections" })).toHaveAttribute("href", "/dashboard/connections");
		expect(screen.queryByRole("link", { name: "Discover" })).not.toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Requests" })).not.toBeInTheDocument();
	});

	test("closes the mobile sidebar after any route change", () => {
		const { rerender } = render(<AppSidebar />);
		mocks.setOpenMobile.mockClear();

		mocks.locationHref = "/dashboard/settings";
		rerender(<AppSidebar />);

		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});

	test("closes the mobile sidebar when the current route is selected", () => {
		render(<AppSidebar />);
		mocks.setOpenMobile.mockClear();

		screen.getByRole("link", { name: "Agents" }).click();

		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});
});
