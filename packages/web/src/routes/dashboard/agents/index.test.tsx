import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, test, vi } from "vitest";
import { AgentsTable } from "@/components/agents/agents-table";
import type { Agent } from "@/components/agents/types";
import { Route } from "./index";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useRouteContext: () => ({
			ownerHandle: "tony",
			session: { user: { id: "user-1" } },
		}),
	}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("@/components/agents/create-agent-dialog", () => ({
	CreateAgentDialog: () => <button type="button">Create agent</button>,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: {
				user: { id: "user-1", username: "tony" },
				session: { activeOrganizationId: null },
			},
			isPending: false,
		}),
	},
}));

vi.mock("@/lib/queries", () => ({
	useOwnedAgents: () => ({ data: [], isPending: false }),
}));

const AgentsPage = Route.options.component as ComponentType;

const agents: Agent[] = [
	{
		agentId: "agent-personal",
		name: "Scout",
		description: "Personal scout",
		username: "scout",
		image: null,
		kind: "persistent",
		lastActiveAt: "2026-09-01T18:45:00.000Z",
		visibility: "public",
		organizationId: null,
	},
	{
		agentId: "agent-two",
		name: "Ops Bot",
		description: "Ops helper",
		username: "ops",
		image: null,
		kind: "ephemeral",
		lastActiveAt: null,
		visibility: "private",
		organizationId: null,
	},
];

describe("agents table", () => {
	test("renders raw owned profiles with handles, descriptions, kinds, and visibility", () => {
		render(<AgentsTable agents={agents} ownerHandle="tony" />);
		expect(screen.getByText("Scout").closest("tr")).toHaveTextContent("tony/scout");
		expect(screen.getByText("Ops Bot")).toBeInTheDocument();
		expect(screen.getByText("Personal scout")).toBeInTheDocument();
		expect(screen.getByText("persistent")).toBeInTheDocument();
		expect(screen.getByText("ephemeral")).toBeInTheDocument();
		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.getByText("Never")).toBeInTheDocument();
		expect(screen.getByText("persistent").closest("tr")?.querySelector("time")).toHaveAttribute(
			"datetime",
			"2026-09-01T18:45:00.000Z",
		);
	});

	test("renders the empty state for an empty response", () => {
		render(<AgentsTable agents={[]} ownerHandle="tony" />);
		expect(screen.getByRole("heading", { name: "No agents yet" })).toBeInTheDocument();
	});
});

describe("agents page", () => {
	test("renders an empty response from the live session", () => {
		render(<AgentsPage />);
		expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "No agents yet" })).toBeInTheDocument();
	});
});
