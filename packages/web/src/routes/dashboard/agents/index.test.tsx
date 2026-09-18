import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { AgentsTable } from "@/components/agents/agents-table";
import type { Agent } from "@/components/agents/types";
import { AgentsPage } from "./-agents-page";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		...options,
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
	useOwnedAgents: () => inventory.value,
}));

const inventory = vi.hoisted(() => ({ value: { data: [] as Agent[], isPending: false } }));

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
		const table = within(screen.getByRole("table"));
		expect(table.getByText("Scout").closest("tr")).toHaveTextContent("tony/scout");
		expect(table.getByText("Ops Bot")).toBeInTheDocument();
		expect(table.getByText("Personal scout")).toBeInTheDocument();
		expect(table.getByText("persistent")).toBeInTheDocument();
		expect(table.getByText("ephemeral")).toBeInTheDocument();
		expect(table.getByText("Contacts")).toBeInTheDocument();
		expect(table.getByText("Private")).toBeInTheDocument();
		expect(table.getByText("Never")).toBeInTheDocument();
		expect(table.getByText("persistent").closest("tr")?.querySelector("time")).toHaveAttribute(
			"datetime",
			"2026-09-01T18:45:00.000Z",
		);
	});

	test("renders the empty state for an empty response", () => {
		render(<AgentsTable agents={[]} ownerHandle="tony" />);
		expect(screen.getByRole("heading", { name: "Give your first agent an identity" })).toBeInTheDocument();
	});
});

describe("agents page", () => {
	test("renders an empty response from the live session", () => {
		render(<AgentsPage />);
		expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Give your first agent an identity" })).toBeInTheDocument();
	});
});

test("filters inventory by lifecycle and full handle, then recovers from no results", () => {
	inventory.value = { data: agents, isPending: false };
	render(<AgentsPage />);
	fireEvent.click(screen.getByRole("button", { name: /Ephemeral/ }));
	expect(screen.queryByText("Scout")).not.toBeInTheDocument();
	expect(within(screen.getByRole("table")).getByText("Ops Bot")).toBeInTheDocument();
	fireEvent.change(screen.getByRole("textbox", { name: "Search agents" }), { target: { value: "tony/scout" } });
	expect(screen.getByRole("heading", { name: "No matching agents" })).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
	fireEvent.change(screen.getByRole("textbox", { name: "Search agents" }), { target: { value: "TONY/SCOUT" } });
	expect(within(screen.getByRole("table")).getByText("Scout")).toBeInTheDocument();
	expect(screen.queryByText("Ops Bot")).not.toBeInTheDocument();
	inventory.value = { data: [], isPending: false };
});
