import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { AgentsTable } from "@/components/agents/agents-table";
import type { Agent } from "@/components/agents/types";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

const agents: Agent[] = [
	{
		agentId: "agent-personal",
		name: "Scout",
		description: "Personal scout",
		username: "scout",
		image: null,
		isPublic: true,
	},
	{
		agentId: "agent-two",
		name: "Ops Bot",
		description: "Ops helper",
		username: "ops",
		image: null,
		isPublic: false,
	},
];

describe("agents table", () => {
	test("renders raw owned profiles with exact handles and visibility", () => {
		render(<AgentsTable agents={agents} ownerHandle="tony" />);
		expect(screen.getByText("Scout").closest("tr")).toHaveTextContent("tony/scout");
		expect(screen.getByText("Ops Bot")).toBeInTheDocument();
		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
	});
});
