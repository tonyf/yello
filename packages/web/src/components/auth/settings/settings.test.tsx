import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { Settings } from "@/components/auth/settings/settings";

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		authClient: {},
		basePaths: { settings: "/dashboard/settings" },
		localization: { settings: { account: "Account", security: "Security", settings: "Settings" } },
		navigate: mocks.navigate,
		plugins: [],
		viewPaths: { settings: { account: "account", security: "security" } },
	}),
	useAuthenticate: vi.fn(),
}));

vi.mock("@/components/auth/settings/account/account-settings", () => ({
	AccountSettings: () => <div>Account settings</div>,
}));

vi.mock("@/components/auth/settings/security/security-settings", () => ({
	SecuritySettings: () => <div>Security settings</div>,
}));

vi.mock("@/components/organizations/organization-settings", () => ({
	OrganizationSettings: () => <div>Organization settings</div>,
}));

describe("Settings navigation", () => {
	test("keeps every labeled tab available in a horizontally scrollable list", () => {
		render(<Settings view="account" />);

		const tabList = screen.getByRole("tablist", { name: "Settings" });
		expect(tabList.parentElement).toHaveClass("scrollbar-subtle", "w-full", "overflow-x-auto");
		expect(tabList).toHaveClass("min-w-max");
		expect(screen.getByRole("tab", { name: "Account" })).toBeVisible();
		expect(screen.getByRole("tab", { name: "Security" })).toBeVisible();
		expect(screen.getByRole("tab", { name: "Organizations" })).toBeVisible();
	});
});
