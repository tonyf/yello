import { render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { Agent, Scope } from "@/components/agents/types";
import { AgentsGroupedSections } from "@/routes/dashboard/agents/index";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

const agents: Agent[] = [
	{
		userId: "agent-personal",
		name: "Scout",
		createdAt: "2026-06-01T00:00:00.000Z",
		agentAuthId: null,
		description: "Personal scout",
		username: "scout",
		image: null,
		isPublic: true,
		teamId: null,
		owner: {
			type: "user",
			userId: "user-1",
			name: "Tony",
			username: "tony",
			image: null,
			handle: "tony",
		},
		ownerHandle: "tony",
		handle: "tony/scout",
	},
	{
		userId: "agent-org",
		name: "Ops Bot",
		createdAt: "2026-06-02T00:00:00.000Z",
		agentAuthId: null,
		description: "Org ops",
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
		handle: "acme/ops",
	},
];

const scopes: Scope[] = [
	{ type: "personal" },
	{
		type: "organization",
		id: "org-1",
		slug: "acme",
		name: "Acme",
		logo: null,
		role: "admin",
		canManage: true,
		teams: [{ id: "team-1", name: "Platform" }],
	},
];

describe("AgentsGroupedSections", () => {
	test("renders personal agents first, followed by organization sections", () => {
		render(
			<AgentsGroupedSections
				agents={agents}
				scopes={scopes}
				onEdit={vi.fn()}
				onRemove={vi.fn()}
				onCreate={vi.fn()}
			/>,
		);

		const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
		expect(headings).toEqual(["Your agents", "Acme"]);

		const personalSection = screen.getByRole("heading", { name: "Your agents" }).closest("section");
		const orgSection = screen.getByRole("heading", { name: "Acme" }).closest("section");
		expect(personalSection).not.toBeNull();
		expect(orgSection).not.toBeNull();

		expect(within(personalSection as HTMLElement).getByText("Scout")).toBeInTheDocument();
		expect(within(personalSection as HTMLElement).getByText("tony/")).toBeInTheDocument();
		expect(within(orgSection as HTMLElement).getByText("Ops Bot")).toBeInTheDocument();
		expect(within(orgSection as HTMLElement).getByText("acme/")).toBeInTheDocument();
		expect(within(orgSection as HTMLElement).getByText("Platform")).toBeInTheDocument();
		expect(within(orgSection as HTMLElement).getByRole("link", { name: /settings/i })).toBeInTheDocument();
	});
});
