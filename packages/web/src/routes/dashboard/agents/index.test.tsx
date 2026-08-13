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
		kind: "persistent",
		name: "Scout",
		createdAt: "2026-06-01T00:00:00.000Z",
		description: "Personal scout",
		username: "scout",
		image: null,
		isPublic: true,
		canManage: true,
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
		agentId: "agent-two",
		kind: "ephemeral",
		name: "Ops Bot",
		createdAt: "2026-06-02T00:00:00.000Z",
		description: "Ops helper",
		username: "ops",
		image: null,
		isPublic: false,
		canManage: true,
		owner: {
			type: "user",
			userId: "user-1",
			name: "Tony",
			username: "tony",
			image: null,
			handle: "tony",
		},
		ownerHandle: "tony",
		handle: "tony/ops",
	},
];

describe("agents table", () => {
	test("renders every owned agent with handles and visibility badges", () => {
		render(<AgentsTable agents={agents} isAdmin onEdit={() => {}} onRemove={() => {}} ownerHandle="tony" />);
		expect(screen.getByText("Scout")).toBeInTheDocument();
		expect(screen.getByText("Ops Bot")).toBeInTheDocument();
		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
	});

	test("hides management actions for non-admin viewers", () => {
		render(<AgentsTable agents={agents} isAdmin={false} onEdit={() => {}} onRemove={() => {}} ownerHandle="tony" />);
		expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument();
	});
});
