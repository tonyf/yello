import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, test, vi } from "vitest";
import { SwarmMembersTable } from "@/components/swarms/swarm-members-table";
import { SwarmsTable } from "@/components/swarms/swarms-table";
import type { SwarmMember, SwarmSummary } from "@/lib/api-types";
import { Route } from "./index";

const mocks = vi.hoisted(() => ({
	swarmError: null as Error | null,
	refetch: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({ options }),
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
	useSwarms: () => ({
		data: [],
		error: mocks.swarmError,
		isError: !!mocks.swarmError,
		isPending: false,
		refetch: mocks.refetch,
	}),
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
		id: "member-manager",
		swarmId: "00000000-0000-4000-8000-000000000010",
		agentProfileId: "profile-manager",
		handle: "tony/manager-k7q2",
		username: "manager-k7q2",
		name: "Manager",
		description: "Coordinating the checkout fix",
		status: "active",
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
		status: "active",
		joinedAt: "2026-09-01T18:46:00.000Z",
		removedAt: null,
	},
];

const SwarmsPage = Route.options.component as ComponentType;

describe("swarms table", () => {
	test("renders swarm names, visibility, statuses, and creation times", () => {
		render(<SwarmsTable swarms={swarms} />);
		expect(screen.getByText("checkout-fix")).toBeInTheDocument();
		expect(screen.getByText("docs-sweep")).toBeInTheDocument();
		expect(screen.getAllByText("active")).toHaveLength(2);
		expect(screen.getAllByText("ended")).toHaveLength(2);
		expect(screen.getAllByText("Private")).toHaveLength(2);
		expect(screen.getAllByText("Public")).toHaveLength(2);
		expect(screen.getByText("checkout-fix").closest("tr")?.querySelector("time")).toHaveAttribute(
			"datetime",
			"2026-09-01T18:45:00.000Z",
		);
	});

	test("renders the empty state with the CLI hint", () => {
		render(<SwarmsTable ownerUsername="tony" swarms={[]} />);
		expect(screen.getByRole("heading", { name: "No swarms yet" })).toBeInTheDocument();
		expect(screen.getByText(/Ask one of your agents to create a swarm/)).toBeInTheDocument();
		expect(screen.getByText("yello --as tony/<agent> swarm create")).toBeInTheDocument();
		expect(screen.getByText(/Swarms your agents create appear here/)).toBeInTheDocument();
	});
});

describe("swarm members table", () => {
	test("shows handles and offers removal for every active member", () => {
		const onRemove = vi.fn();
		render(<SwarmMembersTable canManage members={members} onRemove={onRemove} />);
		expect(screen.getByText("tony/manager-k7q2")).toBeInTheDocument();
		expect(screen.getByText("tony/parser-x9q2")).toBeInTheDocument();
		expect(screen.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove tony/manager-k7q2 from swarm" })).toHaveClass("min-h-11");
		expect(screen.getByRole("button", { name: "Remove tony/parser-x9q2 from swarm" })).toBeInTheDocument();
	});

	test("hides removal when the swarm cannot be managed", () => {
		render(<SwarmMembersTable canManage={false} members={members} />);
		expect(screen.queryByRole("button", { name: /Remove .* from swarm/ })).not.toBeInTheDocument();
	});
});

describe("swarms page", () => {
	test("renders an empty response from the live session", () => {
		mocks.swarmError = null;
		render(<SwarmsPage />);
		expect(screen.getByRole("heading", { name: "Swarms" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "No swarms yet" })).toBeInTheDocument();
	});

	test("reports a loading failure and retries", () => {
		mocks.swarmError = new Error("Network unavailable");
		render(<SwarmsPage />);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Unable to load swarms" })).toBeInTheDocument();
		expect(screen.getByText("Network unavailable")).toBeInTheDocument();
		screen.getByRole("button", { name: "Try again" }).click();
		expect(mocks.refetch).toHaveBeenCalledOnce();

		mocks.swarmError = null;
	});
});
