import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BillingPage } from "@/routes/dashboard/-billing-page";

const mocks = vi.hoisted(() => ({
	agentsError: false,
	agents: undefined as { kind: string; organizationId: string | null; agentAuthId?: string | null }[] | undefined,
	setActive: vi.fn(),
	refetch: vi.fn(),
	attach: vi.fn(),
	openCustomerPortal: vi.fn(),
	customer: {
		subscriptions: [{ planId: "standard", addOn: false, plan: { name: "Standard" } }],
		balances: { agents: { usage: 2, granted: 10, remaining: 8, unlimited: false } },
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
	useOwnedAgents: () => ({
		data: mocks.agents,
		isError: mocks.agentsError,
	}),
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
		mocks.agentsError = false;
		mocks.agents = [
			{ kind: "persistent", organizationId: null, agentAuthId: null },
			{ kind: "ephemeral", organizationId: null },
			{ kind: "persistent", organizationId: "org-admin" },
		];
		mocks.setActive.mockReset().mockResolvedValue({});
		mocks.refetch.mockReset().mockResolvedValue(undefined);
	});

	test("renders only the active scope, derived from the Autumn customer", () => {
		render(<BillingPage />);

		expect(screen.getByText("Your personal billing scope")).toBeInTheDocument();
		expect(screen.getAllByText("Standard").length).toBeGreaterThan(0);
		expect(screen.getByText("Persistent profiles")).toBeInTheDocument();
		expect(screen.getByText("1", { exact: true })).toBeInTheDocument();
		expect(screen.getByText("Plan agent allowance")).toBeInTheDocument();
		expect(screen.getByText("10", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("2 / 10")).not.toBeInTheDocument();
		expect(screen.getByText("Plan agent limits are not currently enforced.")).toBeInTheDocument();
		expect(screen.queryByText("@acme organization billing")).not.toBeInTheDocument();
	});

	test("does not present failed inventory loading as zero profiles", () => {
		mocks.agentsError = true;
		render(<BillingPage />);
		expect(screen.getByText("Unavailable", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("1", { exact: true })).not.toBeInTheDocument();
	});

	test("switching scope sets the active organization before showing its billing", async () => {
		const user = userEvent.setup();
		render(<BillingPage />);

		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme" }));

		expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: "org-admin" });
		expect(mocks.refetch).toHaveBeenCalled();
		expect(await screen.findByText("@acme organization billing")).toBeInTheDocument();
		expect(screen.queryByText("Persistent profiles")).not.toBeInTheDocument();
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
	test("distinguishes pending, confirmed zero, cached failure, and recovered profile counts", () => {
		mocks.agents = undefined;
		const { rerender } = render(<BillingPage />);
		expect(screen.getByText("Loading…", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();
		mocks.agents = [];
		rerender(<BillingPage />);
		expect(screen.getByText("0", { exact: true })).toBeInTheDocument();
		mocks.agents = [{ kind: "persistent", organizationId: null, agentAuthId: null }];
		rerender(<BillingPage />);
		expect(screen.getByText("1", { exact: true })).toBeInTheDocument();
		mocks.agentsError = true;
		rerender(<BillingPage />);
		expect(screen.getByText("Unavailable", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("1", { exact: true })).not.toBeInTheDocument();
		mocks.agentsError = false;
		rerender(<BillingPage />);
		expect(screen.getByText("1", { exact: true })).toBeInTheDocument();
		expect(screen.getByText("10", { exact: true })).toBeInTheDocument();
	});
});
