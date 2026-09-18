import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import {
	hasOrganizationRole,
	OrganizationActivationCallout,
	OrgDangerZone,
	OrgMembersCard,
	OrgTeamsCard,
} from "@/routes/dashboard/settings/organizations/-organization-settings-page";

const { updateAgentMock } = vi.hoisted(() => ({
	updateAgentMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useRouter: () => ({ navigate: vi.fn() }),
}));

vi.mock("autumn-js/react", () => ({
	useCustomer: () => ({
		data: { subscriptions: [] },
		isLoading: false,
		attach: vi.fn(),
		refetch: vi.fn(),
	}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: { user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } },
			isPending: false,
		}),
		organization: {
			updateMemberRole: vi.fn(),
			removeMember: vi.fn(),
			inviteMember: vi.fn(),
			removeTeam: vi.fn(),
			createTeam: vi.fn(),
			delete: vi.fn(),
		},
	},
}));

vi.mock("@/lib/queries", () => ({
	queryKeys: {
		agents: { list: () => ["agents", "list"] },
		scopes: { me: () => ["scopes", "me"] },
	},
	useAgents: () => ({ data: [], isPending: false }),
	useMeScopes: () => ({ data: { scopes: [] }, isPending: false }),
	useUpdateAgent: () => ({ mutateAsync: updateAgentMock, isPending: false }),
}));

function renderWithQueryClient(ui: React.ReactNode) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});

	return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const members = [
	{
		id: "member-1",
		userId: "user-1",
		role: "owner",
		createdAt: "2026-06-01T00:00:00.000Z",
		user: { id: "user-1", name: "Alice Owner", email: "alice@example.com", image: null },
	},
	{
		id: "member-2",
		userId: "user-2",
		role: "member",
		createdAt: "2026-06-02T00:00:00.000Z",
		user: { id: "user-2", name: "Bob Member", email: "bob@example.com", image: null },
	},
];

const organization = {
	id: "org-1",
	name: "Acme",
	slug: "acme",
	createdAt: "2026-06-01T00:00:00.000Z",
	members,
	invitations: [],
};

describe("Org settings", () => {
	test("routes organization activation to seat selection", async () => {
		const onChoosePlan = vi.fn();
		renderWithQueryClient(
			<OrganizationActivationCallout
				scope={{
					type: "organization",
					id: "org-1",
					name: "Acme",
					slug: "acme",
					role: "owner",
					canManage: true,
					logo: null,
					teams: [],
				}}
				canManage
				onChoosePlan={onChoosePlan}
			/>,
		);
		await userEvent.click(await screen.findByRole("button", { name: "Choose Teams plan" }));
		expect(onChoosePlan).toHaveBeenCalledOnce();
	});
	test("renders the members table with human member details", () => {
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage={false} isOwner={false} />,
		);

		expect(screen.getByText("Alice Owner")).toBeInTheDocument();
		expect(screen.getByText("alice@example.com")).toBeInTheDocument();
		expect(screen.getByText("Bob Member")).toBeInTheDocument();
		expect(screen.getByText("bob@example.com")).toBeInTheDocument();
		expect(screen.getByText("Owner")).toBeInTheDocument();
		expect(screen.getByText("Member")).toBeInTheDocument();
	});

	test("keeps owner role out of the admin member and invitation controls", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage isOwner={false} />,
		);

		expect(screen.getByText("Alice Owner")).toBeInTheDocument();
		expect(screen.queryByRole("combobox", { name: "Role for Alice Owner" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Remove Alice Owner" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove Bob Member" })).toBeInTheDocument();
		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(await screen.findByRole("option", { name: "Admin" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();

		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(await screen.findByRole("option", { name: "Admin" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
	});

	test("prevents admins from changing or removing a composite owner target", () => {
		const compositeOwner = {
			...members[0],
			id: "member-composite-owner",
			role: "owner, admin",
			user: { ...members[0].user, id: "user-composite-owner", name: "Composite Owner" },
		};

		renderWithQueryClient(
			<OrgMembersCard
				organizationId="org-1"
				members={[compositeOwner, members[1]]}
				invitations={[]}
				canManage
				isOwner={false}
			/>,
		);

		const ownerRow = screen.getByText("Composite Owner").closest("tr");
		expect(ownerRow).not.toBeNull();
		expect(within(ownerRow as HTMLElement).getByText("Owner")).toBeInTheDocument();
		expect(within(ownerRow as HTMLElement).getByText("Admin")).toBeInTheDocument();
		expect(within(ownerRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument();
		expect(
			within(ownerRow as HTMLElement).queryByRole("button", { name: "Remove Composite Owner" }),
		).not.toBeInTheDocument();
	});

	test("allows an owner to manage a composite owner target while showing every role", () => {
		const compositeOwner = {
			...members[0],
			id: "member-composite-owner",
			role: "owner, admin",
			user: { ...members[0].user, id: "user-composite-owner", name: "Composite Owner" },
		};

		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={[compositeOwner]} invitations={[]} canManage isOwner />,
		);

		const ownerRow = screen.getByText("Composite Owner").closest("tr");
		expect(ownerRow).not.toBeNull();
		expect(within(ownerRow as HTMLElement).getByText("Owner")).toBeInTheDocument();
		expect(within(ownerRow as HTMLElement).getByText("Admin")).toBeInTheDocument();
		expect(
			within(ownerRow as HTMLElement).getByRole("combobox", { name: "Role for Composite Owner" }),
		).toBeInTheDocument();
		expect(
			within(ownerRow as HTMLElement).getByRole("button", { name: "Remove Composite Owner" }),
		).toBeInTheDocument();
	});

	test("hides pending invitation records from non-managers", () => {
		renderWithQueryClient(
			<OrgMembersCard
				organizationId="org-1"
				members={members}
				invitations={[
					{
						id: "invite-private",
						email: "private-invite@example.com",
						role: "owner",
						status: "pending",
						expiresAt: "2026-07-01T00:00:00.000Z",
					},
				]}
				canManage={false}
				isOwner={false}
			/>,
		);

		expect(screen.queryByText("private-invite@example.com")).not.toBeInTheDocument();
		expect(screen.queryByText("Pending Invitations")).not.toBeInTheDocument();
	});

	test("keeps owner available in owner member and invitation controls", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage isOwner />,
		);

		expect(screen.getByRole("combobox", { name: "Role for Alice Owner" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove Alice Owner" })).toBeInTheDocument();
		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(await screen.findByRole("option", { name: "Owner" })).toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(await screen.findByRole("option", { name: "Owner" })).toBeInTheDocument();
	});

	test("defaults non-owner context to non-owner controls", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage isOwner={false} />,
		);

		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
	});

	test("recognizes owner in comma-separated organization roles", () => {
		expect(hasOrganizationRole("member, owner", "owner")).toBe(true);
		expect(hasOrganizationRole("member, admin", "owner")).toBe(false);
	});

	test("shows organization deletion only to owners", () => {
		const { rerender } = renderWithQueryClient(<OrgDangerZone organization={organization} isOwner={false} />);

		expect(screen.queryByRole("button", { name: "Delete organization" })).not.toBeInTheDocument();
		expect(screen.getByText("Only organization owners can delete this organization.")).toBeInTheDocument();

		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<OrgDangerZone organization={organization} isOwner />
			</QueryClientProvider>,
		);
		expect(screen.getByRole("button", { name: "Delete organization" })).toBeInTheDocument();
		expect(screen.queryByText("Only organization owners can delete this organization.")).not.toBeInTheDocument();
	});

	test("renders teams with delete affordances for managers", () => {
		renderWithQueryClient(
			<OrgTeamsCard
				organizationId="org-1"
				teams={[
					{ id: "team-1", name: "Platform" },
					{ id: "team-2", name: "Research" },
				]}
				canManage
			/>,
		);

		expect(screen.getByText("Platform")).toBeInTheDocument();
		expect(screen.getByText("Research")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: /delete team/i })).toHaveLength(2);
	});
});
