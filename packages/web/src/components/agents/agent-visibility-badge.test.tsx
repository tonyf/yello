import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";

describe("AgentVisibilityBadge", () => {
	test("labels a public agent as public", () => {
		const { container } = render(<AgentVisibilityBadge isPublic />);

		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(container.querySelector(".lucide-globe")).toBeInTheDocument();
	});

	test("labels an explicitly organization-shared private agent", () => {
		const { container } = render(<AgentVisibilityBadge isPublic={false} sharedWithViewerOrg />);

		expect(screen.getByText("Shared with your org")).toBeInTheDocument();
		expect(container.querySelector(".lucide-lock")).toBeInTheDocument();
	});

	test("uses a generic private label when no visibility reason is available", () => {
		render(<AgentVisibilityBadge isPublic={false} />);

		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.queryByText("Contact")).not.toBeInTheDocument();
	});

	test("keeps public visibility authoritative if conflicting inputs are supplied", () => {
		render(<AgentVisibilityBadge isPublic sharedWithViewerOrg />);

		expect(screen.getByText("Public")).toBeInTheDocument();
		expect(screen.queryByText("Shared with your org")).not.toBeInTheDocument();
	});
});
