import { render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { BillingPage } from "@/routes/dashboard/billing";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
}));

vi.mock("autumn-js/react", () => ({
	useCustomer: () => ({
		attach: vi.fn(),
		openCustomerPortal: vi.fn(),
		refetch: vi.fn(),
	}),
}));

vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({
		invalidateQueries: vi.fn(),
	}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({ data: { user: { id: "viewer-1" } }, isPending: false }),
	},
}));

const summaries = {
	personal: {
		scope: { type: "personal" as const },
		enabled: true,
		available: true,
		plan: { id: "standard", name: "Standard" },
		agents: { used: 2, granted: 10, remaining: 8, unlimited: false },
		webhooks: true,
	},
	"org-admin": {
		scope: { type: "organization" as const, organizationId: "org-admin" },
		enabled: true,
		available: true,
		plan: { id: "free", name: "Free" },
		agents: { used: 1, granted: 1, remaining: 0, unlimited: false },
		webhooks: false,
	},
	"org-member": {
		scope: { type: "organization" as const, organizationId: "org-member" },
		enabled: true,
		available: true,
		plan: { id: "org", name: "Org" },
		agents: { used: 12, granted: 0, remaining: 0, unlimited: true },
		webhooks: true,
	},
};

vi.mock("@/lib/queries", () => ({
	queryKeys: {
		billing: {
			summary: (scope: string) => ["billing", "summary", scope],
		},
	},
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
	useBillingSummary: (scope = "personal") => ({
		data: summaries[scope as keyof typeof summaries],
		isLoading: false,
		error: null,
	}),
}));

describe("BillingPage", () => {
	test("renders personal and organization billing scopes with actions only for managers", () => {
		render(<BillingPage />);

		expect(screen.getByText("Personal")).toBeInTheDocument();
		expect(screen.getByText("Acme")).toBeInTheDocument();
		expect(screen.getByText("Readonly Org")).toBeInTheDocument();

		const personalCard = screen.getByText("Personal").closest('[data-slot="card"]');
		const adminOrgCard = screen.getByText("Acme").closest('[data-slot="card"]');
		const memberOrgCard = screen.getByText("Readonly Org").closest('[data-slot="card"]');
		expect(personalCard).not.toBeNull();
		expect(adminOrgCard).not.toBeNull();
		expect(memberOrgCard).not.toBeNull();

		expect(within(personalCard as HTMLElement).getByText("2 / 10")).toBeInTheDocument();
		expect(within(adminOrgCard as HTMLElement).getByText("@acme organization billing")).toBeInTheDocument();
		expect(
			within(adminOrgCard as HTMLElement).getAllByRole("button", { name: /choose plan/i }).length,
		).toBeGreaterThan(0);
		expect(within(memberOrgCard as HTMLElement).getByText("@readonly organization billing")).toBeInTheDocument();
		expect(
			within(memberOrgCard as HTMLElement).queryByRole("button", { name: /choose plan/i }),
		).not.toBeInTheDocument();
		expect(
			within(memberOrgCard as HTMLElement).getByText("Only owners and admins can change this plan."),
		).toBeInTheDocument();
	});
});
