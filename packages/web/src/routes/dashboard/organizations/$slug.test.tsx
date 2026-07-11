import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { Agent } from "@/components/agents/types";
import { OrgMembersCard, OrgTeamsCard } from "@/routes/dashboard/organizations/$slug";

const { updateAgentMock } = vi.hoisted(() => ({
	updateAgentMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useRouter: () => ({ navigate: vi.fn() }),
}));

vi.mock("autumn-js/react", () => ({
	useCustomer: () => ({
		attach: vi.fn(),
		refetch: vi.fn(),
	}),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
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
		billing: { summary: (scope: string) => ["billing", "summary", scope] },
	},
	useAgents: () => ({ data: [], isPending: false }),
	useBillingSummary: () => ({ data: null, isLoading: false, error: null }),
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

const orgAgents: Agent[] = [
	{
		userId: "agent-1",
		name: "Ops Bot",
		createdAt: "2026-06-03T00:00:00.000Z",
		agentAuthId: null,
		description: null,
		username: "ops",
		image: null,
		isPublic: false,
		teamId: "team-1",
		owner: {
			type: "organization",
			organizationId: "org-1",
			name: "Acme",
			slug: "acme",
			logo: null,
			handle: "acme",
		},
		ownerHandle: "acme",
	},
];

describe("Org settings", () => {
	test("renders the members table with human member details", () => {
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage={false} />,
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
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage currentRole="admin" />,
		);

		expect(screen.getByText("Alice Owner")).toBeInTheDocument();
		expect(screen.queryByRole("combobox", { name: "Role for Alice Owner" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(await screen.findByRole("option", { name: "Admin" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();

		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(await screen.findByRole("option", { name: "Admin" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
	});

	test("keeps owner available in owner member and invitation controls", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<OrgMembersCard
				organizationId="org-1"
				members={members}
				invitations={[]}
				canManage
				currentRole="member, owner"
			/>,
		);

		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(await screen.findByRole("option", { name: "Owner" })).toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(await screen.findByRole("option", { name: "Owner" })).toBeInTheDocument();
	});

	test("defaults missing role context to non-owner controls", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderWithQueryClient(
			<OrgMembersCard organizationId="org-1" members={members} invitations={[]} canManage currentRole={undefined} />,
		);

		await user.click(screen.getByRole("combobox", { name: "Role for Bob Member" }));
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Invite" }));
		await user.click(screen.getByRole("combobox", { name: "Role" }));
		expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
	});

	test("renders teams and wires agent assignment PATCH mutation", async () => {
		updateAgentMock.mockResolvedValue(undefined);
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		renderWithQueryClient(
			<OrgTeamsCard
				organizationId="org-1"
				teams={[
					{ id: "team-1", name: "Platform" },
					{ id: "team-2", name: "Research" },
				]}
				agents={orgAgents}
				canManage
			/>,
		);

		const platformTeamSummary = screen.getByText(/^1 agent$/).closest("div") as HTMLElement;
		const researchTeamSummary = screen.getByText(/^0 agents$/).closest("div") as HTMLElement;

		expect(within(platformTeamSummary).getByText("Platform")).toBeInTheDocument();
		expect(within(researchTeamSummary).getByText("Research")).toBeInTheDocument();

		await user.click(screen.getByRole("combobox", { name: "Team for Ops Bot" }));
		await user.click(await screen.findByRole("option", { name: "Research" }));

		await waitFor(() => {
			expect(updateAgentMock).toHaveBeenCalledWith({
				userId: "agent-1",
				patch: { teamId: "team-2" },
			});
		});
	});
});
