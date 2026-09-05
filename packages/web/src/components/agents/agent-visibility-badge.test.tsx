import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";

describe("AgentVisibilityBadge", () => {
	test("labels a public agent as public", () => {
		const { container } = render(<AgentVisibilityBadge visibility="public" />);

		expect(screen.getByText("Contacts")).toBeInTheDocument();
		expect(container.querySelector(".lucide-globe")).toBeInTheDocument();
	});

	test("labels an organization-visible agent", () => {
		const { container } = render(<AgentVisibilityBadge visibility="organization" />);

		expect(screen.getByText("Organization")).toBeInTheDocument();
		expect(container.querySelector(".lucide-building-2")).toBeInTheDocument();
	});

	test("labels a private agent as private", () => {
		render(<AgentVisibilityBadge visibility="private" />);

		expect(screen.getByText("Private")).toBeInTheDocument();
	});
});
