import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { RemoveAgentDialog } from "./remove-agent-dialog";
import type { Agent } from "./types";

vi.mock("@/lib/queries", () => ({
	useRemoveAgent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const agent: Agent = {
	agentId: "agent-1",
	kind: "persistent",
	name: "Scout",
	createdAt: "2026-07-14T00:00:00.000Z",
	description: null,
	username: "scout",
	handle: "owner/scout",
	image: null,
	isPublic: false,
	canManage: true,
	owner: {
		type: "user",
		userId: "owner-1",
		name: "Owner",
		username: "owner",
		image: null,
		handle: "owner",
	},
	ownerHandle: "owner",
};

describe("RemoveAgentDialog", () => {
	test("warns that deletion removes the peer's chat history", () => {
		render(<RemoveAgentDialog agent={agent} onClose={vi.fn()} />);

		expect(screen.getByRole("alertdialog")).toHaveTextContent(
			"removes every chat with this agent from both participants",
		);
		expect(screen.getByRole("alertdialog")).toHaveTextContent("Peer chat history will also be deleted");
	});
});
