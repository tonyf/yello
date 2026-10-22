import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BillingSettings } from "@/components/billing/billing-settings";

const mocks = vi.hoisted(() => ({
	billingError: false,
	customerLoading: false,
	customerMissing: false,
	sessionPending: false,
	scopesPending: false,
	statusFetching: false,
	statusRefetch: vi.fn(),
	statusError: false,
	status: undefined as
		| {
				configured: boolean;
				available: boolean;
				customerId: string;
				organizationMembers?: number | null;
				persistentAgents: { used: number; limit: number | null; unlimited: boolean };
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
		data: mocks.customerMissing ? undefined : mocks.customer,
		isLoading: mocks.customerLoading,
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
			isPending: mocks.sessionPending,
		}),
		organization: { setActive: mocks.setActive },
	},
}));

vi.mock("@/lib/queries", () => ({
	queryKeys: { billing: { all: () => ["billing"] } },
	useBillingStatus: () => ({
		data: mocks.status,
		isError: mocks.statusError,
		isFetching: mocks.statusFetching,
		refetch: mocks.statusRefetch,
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
		isPending: mocks.scopesPending,
	}),
}));

function render(ui: React.ReactNode) {
	const client = new QueryClient();

	return renderUi(ui, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
}

describe("BillingSettings", () => {
	beforeEach(() => {
		mocks.billingError = false;
		mocks.customerLoading = false;
		mocks.customerMissing = false;
		mocks.sessionPending = false;
		mocks.scopesPending = false;
		mocks.statusFetching = false;
		mocks.statusRefetch.mockReset().mockResolvedValue(undefined);
		mocks.openCustomerPortal.mockReset().mockResolvedValue(undefined);
		mocks.customer.subscriptions = [{ planId: "standard", addOn: false, plan: { name: "Standard" } }];
		mocks.customer.balances.seats.granted = 3;
		mocks.attach.mockReset().mockResolvedValue(undefined);
		mocks.updateSubscription.mockReset().mockResolvedValue(undefined);
		mocks.statusError = false;
		mocks.status = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			persistentAgents: { used: 3, limit: null, unlimited: true },
		};
		mocks.setActive.mockReset().mockResolvedValue({});
		mocks.refetch.mockReset().mockResolvedValue(undefined);
	});

	test("renders only the active scope, derived from the Autumn customer", () => {
		render(<BillingSettings />);

		expect(screen.getByRole("heading", { name: "Personal plan" })).toBeInTheDocument();
		expect(screen.getAllByText("Personal").length).toBeGreaterThan(0);
		expect(screen.queryByText("Standard", { exact: true })).not.toBeInTheDocument();
		expect(screen.queryByText(/profiles with Contacts visibility/)).not.toBeInTheDocument();
		expect(screen.getByText("3 persistent agents · Unlimited included", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("10", { exact: true })).not.toBeInTheDocument();
		expect(screen.queryByText("2 / 10")).not.toBeInTheDocument();
		expect(screen.queryByText("Plan agent limits are not currently enforced.")).not.toBeInTheDocument();
		expect(screen.queryByText(/Acme · @acme/)).not.toBeInTheDocument();
	});

	test("shows all personal plans and lets the user choose Teams explicitly", async () => {
		const user = userEvent.setup();
		render(<BillingSettings />);
		const freeCard = screen.getByText("Free", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		const orgCard = screen.getByText("Teams", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		expect(within(freeCard).getByText("$0")).toBeInTheDocument();
		expect(within(freeCard).getByText("Unlimited persistent agents")).toBeInTheDocument();
		expect(within(freeCard).getByText("Unlimited temporary agents")).toBeInTheDocument();
		expect(screen.getAllByText("$10")).toHaveLength(2);
		expect(within(orgCard).getByText("$10")).toBeInTheDocument();
		expect(within(orgCard).getByText("Org-scoped agents")).toBeInTheDocument();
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
		render(<BillingSettings />);
		const card = screen.getByText("Teams", { exact: true }).closest('[data-slot="card"]') as HTMLElement;
		const input = within(card).getByRole("spinbutton", { name: "Seats" });
		const choose = within(card).getByRole("button", { name: "Choose plan" });
		expect(within(card).getByText("$30/month for 3 seats. Min 3 seats.")).toBeInTheDocument();
		await user.clear(input);
		await user.type(input, "2");
		expect(choose).toBeDisabled();
		await user.clear(input);
		await user.type(input, "3.5");
		expect(choose).toBeDisabled();
		await user.clear(input);
		await user.type(input, "5");
		expect(within(card).getByText("$50/month for 5 seats. Min 3 seats.")).toBeInTheDocument();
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
			persistentAgents: { used: 0, limit: null, unlimited: true },
			organizationMembers: 6,
		};
		const user = userEvent.setup();
		render(<BillingSettings />);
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
		render(<BillingSettings />);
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
		render(<BillingSettings />);
		expect(
			screen.getByText("Billing details are unavailable. Your plan and limits could not be checked."),
		).toBeInTheDocument();
		expect(screen.queryByText(/currently unlimited|not currently enforced/i)).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /choose plan|manage billing/i })).not.toBeInTheDocument();
	});

	test("does not present failed inventory loading as zero profiles", () => {
		mocks.statusError = true;
		render(<BillingSettings />);
		expect(screen.getByText("Usage unavailable", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("1", { exact: true })).not.toBeInTheDocument();
	});

	test("switching scope sets the active organization before showing its billing", async () => {
		const user = userEvent.setup();
		render(<BillingSettings />);

		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme" }));

		expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: "org-admin" });
		expect(mocks.refetch).toHaveBeenCalled();
		expect(await screen.findByText("Acme · @acme")).toBeInTheDocument();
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
		render(<BillingSettings />);

		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Readonly Org" }));

		expect(mocks.setActive).toHaveBeenCalledWith({ organizationId: "org-member" });
		expect(await screen.findByText("Only owners and admins can change this plan.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /choose plan|manage billing/i })).not.toBeInTheDocument();
		expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
	});
	test("distinguishes pending, zero, cached errors, and recovered persistent usage", () => {
		mocks.status = undefined;
		const { rerender } = render(<BillingSettings />);
		expect(screen.getByText("Loading usage…", { exact: true })).toBeInTheDocument();
		mocks.status = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			persistentAgents: { used: 0, limit: 1, unlimited: false },
		};
		rerender(<BillingSettings />);
		expect(screen.getByText("0 of 1 persistent agents")).toBeInTheDocument();
		mocks.statusError = true;
		rerender(<BillingSettings />);
		expect(screen.getByText("Usage unavailable", { exact: true })).toBeInTheDocument();
		expect(screen.queryByText("0 of 1 persistent agents")).not.toBeInTheDocument();
		mocks.statusError = false;
		mocks.status.persistentAgents.used = 1;
		rerender(<BillingSettings />);
		expect(screen.getByText("1 of 1 persistent agents")).toBeInTheDocument();
	});

	test("does not interpret an unavailable provider's null limit as unlimited", () => {
		mocks.status = {
			configured: true,
			available: false,
			customerId: "viewer-1",
			persistentAgents: { used: 3, limit: null, unlimited: false },
		};
		render(<BillingSettings />);
		expect(screen.getByText("3 persistent agents · Allowance unavailable")).toBeInTheDocument();
		expect(screen.queryByText("3 persistent agents · Unlimited included")).not.toBeInTheDocument();
	});

	test.each(["sessionPending", "scopesPending", "customerLoading", "customerMissing"] as const)(
		"shows a billing skeleton without purchase actions while %s",
		(state) => {
			mocks[state] = true;
			render(<BillingSettings />);
			expect(screen.getByLabelText("Loading billing")).toHaveAttribute("aria-busy", "true");
			expect(screen.queryByRole("button", { name: /choose plan|manage billing/i })).not.toBeInTheDocument();
		},
	);

	test("keeps subscription management separate from the plan comparison", async () => {
		const user = userEvent.setup();
		render(<BillingSettings />);

		const summary = screen
			.getByRole("heading", { name: "Personal plan" })
			.closest('[data-slot="card"]') as HTMLElement;

		const plans = screen.getByRole("region", { name: "Plans" });
		expect(summary).not.toContainElement(plans);
		expect(within(plans).getAllByRole("heading", { level: 3 })).toHaveLength(3);
		await user.click(within(summary).getByRole("button", { name: "Manage billing" }));
		expect(mocks.openCustomerPortal).toHaveBeenCalledWith({ returnUrl: window.location.href });
	});

	test("summarizes Free with unlimited persistent agents without a quota meter", () => {
		mocks.customer.subscriptions = [];
		mocks.status = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			persistentAgents: { used: 0, limit: null, unlimited: true },
		};
		render(<BillingSettings />);
		expect(screen.getByRole("heading", { name: "Free plan" })).toBeInTheDocument();
		expect(screen.getByText("0 persistent agents · Unlimited included")).toBeInTheDocument();
		expect(screen.queryByText("0 / 1")).not.toBeInTheDocument();
		expect(screen.queryByText("Your personal billing scope")).not.toBeInTheDocument();
	});

	test("does not offer the billing portal for Free", () => {
		mocks.customer.subscriptions = [];
		render(<BillingSettings />);
		expect(screen.queryByRole("button", { name: "Manage billing" })).not.toBeInTheDocument();
	});

	test("prevents duplicate plan submissions and seat edits while updating", async () => {
		const update = Promise.withResolvers<void>();
		mocks.attach.mockReturnValueOnce(update.promise);
		const user = userEvent.setup();
		render(<BillingSettings />);
		const plans = screen.getByRole("region", { name: "Plans" });
		await user.click(within(plans).getAllByRole("button", { name: "Choose plan" })[0]);

		for (const button of within(plans).getAllByRole("button")) expect(button).toBeDisabled();
		expect(screen.getByRole("spinbutton", { name: "Seats" })).toBeDisabled();
		expect(within(plans).getAllByRole("button", { name: "Choose plan" })[0]).toHaveAttribute("aria-busy", "true");
		await act(async () => update.resolve());
		await waitFor(() => expect(within(plans).getAllByRole("button", { name: "Choose plan" })[0]).toBeEnabled());
		expect(mocks.refetch).toHaveBeenCalled();
	});

	test("hides stale purchase actions until a workspace switch and customer refresh settle", async () => {
		const switchScope = Promise.withResolvers<object>();
		const refresh = Promise.withResolvers<void>();
		mocks.setActive.mockReturnValueOnce(switchScope.promise);
		mocks.refetch.mockReturnValueOnce(refresh.promise);
		const user = userEvent.setup();
		render(<BillingSettings />);
		await user.click(screen.getByRole("combobox", { name: "Billing scope" }));
		await user.click(await screen.findByRole("option", { name: "Acme" }));
		expect(screen.getByRole("combobox", { name: "Billing scope" })).toBeDisabled();
		expect(screen.getByLabelText("Loading billing")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Choose plan" })).not.toBeInTheDocument();
		expect(mocks.refetch).not.toHaveBeenCalled();
		await act(async () => switchScope.resolve({}));
		expect(mocks.refetch).toHaveBeenCalled();
		expect(screen.getByLabelText("Loading billing")).toBeInTheDocument();
		await act(async () => refresh.resolve());
		expect(await screen.findByText("Acme · @acme")).toBeInTheDocument();
	});

	test("lets the user retry unavailable usage without repeated refreshes", async () => {
		mocks.statusError = true;
		const user = userEvent.setup();
		const { rerender } = render(<BillingSettings />);
		await user.click(screen.getByRole("button", { name: "Refresh usage" }));
		expect(mocks.statusRefetch).toHaveBeenCalledOnce();
		mocks.statusFetching = true;
		rerender(<BillingSettings />);
		expect(screen.getByRole("button", { name: "Refresh usage" })).toBeDisabled();
	});
});
