import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render as renderUi, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BillingPage } from "@/routes/dashboard/-billing-page";

const mocks = vi.hoisted(() => ({
	billingError: false,
	statusError: false,
	status: undefined as
		| {
				configured: boolean;
				available: boolean;
				customerId: string;
				organizationMembers?: number | null;
				publicAgents: { used: number; limit: number | null; unlimited: boolean };
		  }
		| undefined,
	setActive: vi.fn(),
	refetch: vi.fn(),
	attach: vi.fn(),
	updateSubscription: vi.fn(),
	openCustomerPortal: vi.fn(),
	customer: {
		subscriptions: [{ planId: "standard", addOn: false, plan: { name: "Standard" } }],
		balances: {
			agents: { usage: 2, granted: 10, remaining: 8, unlimited: false },
			seats: { usage: 0, granted: 3, remaining: 3, unlimited: false },
		},
	},
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
}));

vi.mock("autumn-js/react", () => ({
	useCustomer: () => ({
		data: mocks.customer,
		isLoading: false,
		error: mocks.billingError ? new Error("Billing unavailable") : null,
		attach: mocks.attach,
		updateSubscription: mocks.updateSubscription,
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
	queryKeys: { billing: { all: () => ["billing"] } },
	useBillingStatus: () => ({ data: mocks.status, isError: mocks.statusError, refetch: vi.fn() }),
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

function render(ui: React.ReactNode) {
	const client = new QueryClient();

	return renderUi(ui, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
}

describe("BillingPage", () => {
	beforeEach(() => {
		mocks.billingError = false;
		mocks.customer.subscriptions = [{ planId: "standard", addOn: false, plan: { name: "Standard" } }];
		mocks.customer.balances.seats.granted = 3;
		mocks.attach.mockReset().mockResolvedValue(undefined);
		mocks.updateSubscription.mockReset().mockResolvedValue(undefined);
		mocks.statusError = false;
		mocks.status = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			publicAgents: { used: 3, limit: null, unlimited: true },
		};
		mocks.setActive.mockReset().mockResolvedValue({});
		mocks.refetch.mockReset().mockResolvedValue(undefined);
	});

	test("renders only the active scope, derived from the Autumn customer", () => {
		render(<BillingPage />);

		expect(screen.getByText("Your personal billing scope")).toBeInTheDocument();
		expect(screen.getAllByText("Personal").length).toBeGreaterThan(0);
		expect(screen.queryByText("Standard", { exact: true })).not.toBeInTheDocument();
		expect(screen.getByText("Public agents")).toBeInTheDocument();
		expect(screen.getByText("3 / Unlimited", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("10", { exact: true })).not.toBeInTheDocument();
		expect(screen.queryByText("2 / 10")).not.toBeInTheDocument();
		expect(screen.queryByText("Plan agent limits are not currently enforced.")).not.toBeInTheDocument();
		expect(screen.queryByText("@acme organization billing")).not.toBeInTheDocument();
	});

	test("shows all personal plans and lets the user choose Teams explicitly", async () => {
		const user = userEvent.setup();
		render(<BillingPage />);
		const freeCard = screen.getByText("Free", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		const orgCard = screen.getByText("Teams", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		expect(within(freeCard).getByText("$0")).toBeInTheDocument();
		expect(within(freeCard).getByText("1 public agent")).toBeInTheDocument();
		expect(within(freeCard).getByText("Unlimited private agents")).toBeInTheDocument();
		expect(screen.getAllByText("$10")).toHaveLength(2);
		expect(screen.getByText(/Every plan includes connections/)).toBeInTheDocument();
		expect(within(orgCard).getByText("$10")).toBeInTheDocument();
		expect(within(orgCard).getByText("Organization creation")).toBeInTheDocument();
		expect(
			within(orgCard).getByText(
				"Each organization has its own subscription, billed separately from your personal account.",
			),
		).toBeInTheDocument();
		await user.click(within(orgCard).getByRole("button", { name: "Choose plan" }));
		expect(mocks.attach).toHaveBeenCalledWith({
			planId: "org",
			featureQuantities: [{ featureId: "seats", quantity: 3 }],
		});
		await user.click(within(freeCard).getByRole("button", { name: "Choose plan" }));
		expect(mocks.attach).toHaveBeenCalledWith({ planId: "free" });
	});

	test("validates the seat minimum and passes the total prepaid quantity", async () => {
		const user = userEvent.setup();
		render(<BillingPage />);
		const card = screen.getByText("Teams", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		const input = within(card).getByRole("spinbutton", { name: "Seats" });
		const choose = within(card).getByRole("button", { name: "Choose plan" });
		expect(within(card).getByText("$30/month for 3 seats")).toBeInTheDocument();
		await user.clear(input);
		await user.type(input, "2");
		expect(choose).toBeDisabled();
		await user.clear(input);
		await user.type(input, "3.5");
		expect(choose).toBeDisabled();
		await user.clear(input);
		await user.type(input, "5");
		expect(within(card).getByText("$50/month for 5 seats")).toBeInTheDocument();
		await user.click(choose);
		expect(mocks.attach).toHaveBeenCalledWith({
			planId: "org",
			featureQuantities: [{ featureId: "seats", quantity: 5 }],
		});
	});

	test("requires enough seats for existing organization members", async () => {
		mocks.status = {
			configured: true,
			available: true,
			customerId: "org-admin",
			publicAgents: { used: 0, limit: null, unlimited: true },
			organizationMembers: 6,
		};
		const user = userEvent.setup();
		render(<BillingPage />);
		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme" }));
		const input = screen.getByRole("spinbutton", { name: "Seats" });
		expect(input).toHaveValue(6);
		await user.clear(input);
		await user.type(input, "5");
		expect(screen.getByRole("button", { name: "Choose plan" })).toBeDisabled();
	});

	test("updates existing Teams seats through the subscription API", async () => {
		mocks.customer.subscriptions = [{ planId: "org", addOn: false, plan: { name: "Teams" } }];
		mocks.customer.balances.seats.granted = 5;
		const user = userEvent.setup();
		render(<BillingPage />);
		const input = screen.getByRole("spinbutton", { name: "Seats" });
		expect(input).toHaveValue(5);
		await user.clear(input);
		await user.type(input, "4");
		await user.click(screen.getByRole("button", { name: "Update seats" }));
		expect(mocks.updateSubscription).toHaveBeenCalledWith({
			planId: "org",
			featureQuantities: [{ featureId: "seats", quantity: 4 }],
		});
		expect(mocks.attach).not.toHaveBeenCalled();
	});

	test("does not claim unlimited entitlements when billing fails", () => {
		mocks.billingError = true;
		render(<BillingPage />);
		expect(
			screen.getByText("Billing details are unavailable. Your plan and limits could not be checked."),
		).toBeInTheDocument();
		expect(screen.queryByText(/currently unlimited|not currently enforced/i)).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /choose plan|manage billing/i })).not.toBeInTheDocument();
	});

	test("does not present failed inventory loading as zero profiles", () => {
		mocks.statusError = true;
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
		expect(screen.getAllByRole("button", { name: /choose plan/i })).toHaveLength(1);
		await user.click(screen.getByRole("button", { name: /choose plan/i }));
		expect(mocks.attach).toHaveBeenCalledWith({
			planId: "org",
			featureQuantities: [{ featureId: "seats", quantity: 3 }],
		});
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
	test("distinguishes pending, zero, cached errors, and recovered public usage", () => {
		mocks.status = undefined;
		const { rerender } = render(<BillingPage />);
		expect(screen.getByText("Loading…", { exact: true })).toBeInTheDocument();
		mocks.status = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			publicAgents: { used: 0, limit: 1, unlimited: false },
		};
		rerender(<BillingPage />);
		expect(screen.getByText("0 / 1")).toBeInTheDocument();
		mocks.statusError = true;
		rerender(<BillingPage />);
		expect(screen.getByText("Unavailable", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("0 / 1")).not.toBeInTheDocument();
		mocks.statusError = false;
		mocks.status.publicAgents.used = 1;
		rerender(<BillingPage />);
		expect(screen.getByText("1 / 1")).toBeInTheDocument();
	});

	test("does not interpret an unavailable provider's null limit as unlimited", () => {
		mocks.status = {
			configured: true,
			available: false,
			customerId: "viewer-1",
			publicAgents: { used: 3, limit: null, unlimited: false },
		};
		render(<BillingPage />);
		expect(screen.getByText("3 / Unavailable")).toBeInTheDocument();
		expect(screen.queryByText("3 / Unlimited")).not.toBeInTheDocument();
	});
});
