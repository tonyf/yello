import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NavUser } from "@/components/nav-user";

const mocks = vi.hoisted(() => ({
	clear: vi.fn(),
	navigate: vi.fn(),
	setOpenMobile: vi.fn(),
	signOut: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ clear: mocks.clear }) }));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, onClick }: React.PropsWithChildren<{ onClick?: () => void }>) => (
		<a href="/" onClick={onClick}>
			{children}
		</a>
	),
	useRouter: () => ({ navigate: mocks.navigate }),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));

vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));

vi.mock("@/components/auth/user/user-view", () => ({
	UserView: ({ user }: { user?: { email?: string | null; name?: string | null } }) => (
		<span>{user?.name ?? user?.email ?? "User"}</span>
	),
}));

vi.mock("@/components/ui/sidebar", () => ({
	SidebarMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	SidebarMenuButton: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
	SidebarMenuItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	useSidebar: () => ({
		closeMobileSidebar: () => mocks.setOpenMobile(false),
		isMobile: true,
	}),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
	DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	DropdownMenuGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	DropdownMenuItem: ({
		children,
		disabled,
		onSelect,
	}: React.PropsWithChildren<{ disabled?: boolean; onSelect?: () => void }>) => (
		<button type="button" disabled={disabled} onClick={onSelect}>
			{children}
		</button>
	),
	DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	DropdownMenuSeparator: () => <hr />,
	DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.navigate.mockResolvedValue(undefined);
});

describe("NavUser", () => {
	test("closes the mobile sidebar when a same-route settings link is selected", async () => {
		const user = userEvent.setup();
		render(<NavUser user={{ name: "Alice", email: "alice@example.com", avatar: "" }} />);

		await user.click(screen.getByRole("link", { name: "Settings" }));

		expect(mocks.setOpenMobile).toHaveBeenCalledWith(false);
	});

	test("keeps authenticated cache and navigation intact when sign out fails", async () => {
		mocks.signOut.mockResolvedValue({ data: null, error: { message: "Session service unavailable" } });
		const user = userEvent.setup();
		render(<NavUser user={{ name: "Alice", email: "alice@example.com", avatar: "" }} />);

		await user.click(screen.getByRole("button", { name: "Log out" }));

		await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Session service unavailable"));
		expect(mocks.clear).not.toHaveBeenCalled();
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	test("clears viewer data and navigates only after sign out succeeds", async () => {
		mocks.signOut.mockResolvedValue({ data: { success: true }, error: null });
		const user = userEvent.setup();
		render(<NavUser user={{ name: "Alice", email: "alice@example.com", avatar: "" }} />);

		await user.click(screen.getByRole("button", { name: "Log out" }));

		await waitFor(() => expect(mocks.clear).toHaveBeenCalledTimes(1));
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/sign-in" });
		expect(mocks.toastError).not.toHaveBeenCalled();
	});
});

describe("NavUser sharing", () => {
	test("copies a connect link that opens the add dialog with your handle", async () => {
		const user = userEvent.setup();
		const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();

		render(<NavUser user={{ name: "Tony", email: "tony@example.test", avatar: "", username: "tony" }} />);
		await user.click(screen.getByRole("button", { name: "Copy connect link" }));

		expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/dashboard/connections?add=@tony`);
		expect(mocks.toastSuccess).toHaveBeenCalled();
	});

	test("hides sharing until a handle exists", () => {
		render(<NavUser user={{ name: "Tony", email: "tony@example.test", avatar: "" }} />);

		expect(screen.queryByRole("button", { name: "Copy handle" })).not.toBeInTheDocument();
	});
});
