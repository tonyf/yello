import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AppSidebar } from "@/components/app-sidebar";

const mocks = vi.hoisted(() => ({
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
	useSidebar: () => ({ setOpenMobile: mocks.setOpenMobile }),
}));

beforeEach(() => {
	vi.clearAllMocks();
});

describe("AppSidebar", () => {
	test("closes the mobile sidebar after navigation", async () => {
		const user = userEvent.setup();
		render(<AppSidebar />);

		await user.click(screen.getByRole("link", { name: "Connections" }));

		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});
});
