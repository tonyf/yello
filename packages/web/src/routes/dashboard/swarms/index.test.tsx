import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { SwarmMembersTable } from "@/components/swarms/swarm-members-table";
import { SwarmsTable } from "@/components/swarms/swarms-table";
import type { SwarmMember, SwarmSummary } from "@/lib/api-types";
import { SwarmsPage } from "./index";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => options,
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: { user: { id: "user-1", username: "tony" }, session: { activeOrganizationId: null } },
			isPending: false,
		}),
	},
}));

vi.mock("@/lib/queries", () => ({
	useSwarms: () => ({ data: [], isPending: false }),
}));

const swarms: SwarmSummary[] = [
	{
		swarm: {
			id: "00000000-0000-4000-8000-000000000010",
			ownerUserId: "user-1",
			organizationId: null,
			name: "checkout-fix",
			visibility: "private",
			status: "active",
			createdAt: "2026-09-01T18:45:00.000Z",
			endedAt: null,
		},
		membership: null,
	},
	{
		swarm: {
			id: "00000000-0000-4000-8000-000000000011",
			ownerUserId: "user-1",
			organizationId: null,
			name: "docs-sweep",
			visibility: "public",
			status: "ended",
			createdAt: "2026-08-30T10:00:00.000Z",
			endedAt: "2026-08-31T10:00:00.000Z",
		},
		membership: null,
	},
];

const members: SwarmMember[] = [
	{
		id: "member-orchestrator",
		swarmId: "00000000-0000-4000-8000-000000000010",
		agentProfileId: "profile-orchestrator",
		handle: "tony/orchestrator-k7q2",
		username: "orchestrator-k7q2",
		name: "Orchestrator",
		description: "Coordinating the checkout fix",
		role: "orchestrator",
		status: "active",
		createdBySwarm: false,
		joinedAt: "2026-09-01T18:45:00.000Z",
		removedAt: null,
	},
	{
		id: "member-parser",
		swarmId: "00000000-0000-4000-8000-000000000010",
		agentProfileId: "profile-parser",
		handle: "tony/parser-x9q2",
		username: "parser-x9q2",
		name: "Parser",
		description: null,
		role: "parser",
		status: "active",
		createdBySwarm: true,
		joinedAt: "2026-09-01T18:46:00.000Z",
		removedAt: null,
	},
];

describe("swarms table", () => {
	test("renders swarm names, visibility, statuses, and creation times", () => {
		render(<SwarmsTable swarms={swarms} />);
		expect(screen.getByText("checkout-fix")).toBeInTheDocument();
		expect(screen.getByText("docs-sweep")).toBeInTheDocument();
		expect(screen.getByText("active")).toBeInTheDocument();
		expect(screen.getByText("ended")).toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(screen.getByText("checkout-fix").closest("tr")?.querySelector("time")).toHaveAttribute(
			"datetime",
			"2026-09-01T18:45:00.000Z",
		);
	});

	test("renders the empty state with the CLI hint", () => {
		render(<SwarmsTable swarms={[]} />);
		expect(screen.getByRole("heading", { name: "No swarms yet" })).toBeInTheDocument();
		expect(screen.getByText(/swarm create/)).toBeInTheDocument();
	});
});

describe("swarm members table", () => {
	test("shows handles and roles, and offers removal for every active member", () => {
		const onRemove = vi.fn();
		render(<SwarmMembersTable canManage members={members} onRemove={onRemove} />);
		expect(screen.getByText("tony/orchestrator-k7q2")).toBeInTheDocument();
		expect(screen.getByText("tony/parser-x9q2")).toBeInTheDocument();
		expect(screen.getByText("orchestrator")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
	});

	test("hides removal when the swarm cannot be managed", () => {
		render(<SwarmMembersTable canManage={false} members={members} />);
		expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
	});
});

describe("swarms page", () => {
	test("renders an empty response from the live session", () => {
		render(<SwarmsPage />);
		expect(screen.getByRole("heading", { name: "Swarms" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "No swarms yet" })).toBeInTheDocument();
	});
});
