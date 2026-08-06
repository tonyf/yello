import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BillingPage } from "@/routes/dashboard/billing";

const mocks = vi.hoisted(() => ({
	setActive: vi.fn(),
	refetch: vi.fn(),
	attach: vi.fn(),
	openCustomerPortal: vi.fn(),
	customer: {
		subscriptions: [{ planId: "standard", addOn: false, plan: { name: "Standard" } }],
		balances: { agents: { usage: 2, granted: 10, remaining: 8, unlimited: false } },
		flags: { webhooks: true },
	},
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
}));

vi.mock("autumn-js/react", () => ({
	useCustomer: () => ({
		data: mocks.customer,
		isLoading: false,
		error: null,
		attach: mocks.attach,
		openCustomerPortal: mocks.openCustomerPortal,
		refetch: mocks.refetch,
	}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: { user: { id: "viewer-1" }, session: { activeOrganizationId: null } },
			isPending: false,
		}),
		organization: { setActive: mocks.setActive },
	},
}));

vi.mock("@/lib/queries", () => ({
	useMeScopes: () => ({
		data: {
			scopes: [
				{ type: "personal" },
				{
					type: "organization",
					id: "org-admin",
					slug: "acme",
					name: "Acme",
					logo: null,
					role: "admin",
					canManage: true,
					teams: [],
				},
				{
					type: "organization",
					id: "org-member",
					slug: "readonly",
					name: "Readonly Org",
					logo: null,
					role: "member",
					canManage: false,
					teams: [],
				},
			],
		},
		isPending: false,
	}),
}));

describe("BillingPage", () => {
	beforeEach(() => {
		mocks.setActive.mockReset().mockResolvedValue({});
		mocks.refetch.mockReset().mockResolvedValue(undefined);
	});

	test("renders only the active scope, derived from the Autumn customer", () => {
		render(<BillingPage />);

		expect(screen.getByText("Your personal billing scope")).toBeInTheDocument();
		expect(screen.getAllByText("Standard").length).toBeGreaterThan(0);
		expect(screen.getByText("2 / 10")).toBeInTheDocument();
		expect(screen.getByText("Enabled")).toBeInTheDocument();
		expect(screen.queryByText("@acme organization billing")).not.toBeInTheDocument();
	});

	test("switching scope sets the active organization before showing its billing", async () => {
		const user = userEvent.setup();
		render(<BillingPage />);

		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme" }));

		expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: "org-admin" });
		expect(mocks.refetch).toHaveBeenCalled();
		expect(await screen.findByText("@acme organization billing")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: /choose plan/i }).length).toBeGreaterThan(0);
	});

	test("non-managers get a read-only card for their organization", async () => {
		const user = userEvent.setup();
		render(<BillingPage />);

		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Readonly Org" }));

		expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: "org-member" });
		expect(await screen.findByText("Only owners and admins can change this plan.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /choose plan/i })).not.toBeInTheDocument();
	});
});
