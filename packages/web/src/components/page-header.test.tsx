import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";

test("compiled page chrome updates its props and removes stale actions", () => {
	const { rerender } = render(
		<PageHeader
			title="Agents"
			description="Agent identities"
			actions={<button type="button">Create agent</button>}
		/>,
	);

	expect(screen.getByRole("button", { name: "Create agent" })).toBeInTheDocument();
	rerender(<PageHeader title="Swarms" description="Shared tasks" />);
	expect(screen.getByRole("heading", { name: "Swarms" })).toBeInTheDocument();
	expect(screen.getByText("Shared tasks")).toBeInTheDocument();
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("compiled loading status updates its accessible label", () => {
	const { rerender } = render(<PageLoading label="Loading agents" />);
	expect(screen.getByRole("status", { name: "Loading agents" })).toBeInTheDocument();
	rerender(<PageLoading label="Loading swarms" />);
	expect(screen.getByRole("status", { name: "Loading swarms" })).toBeInTheDocument();
	expect(screen.queryByRole("status", { name: "Loading agents" })).not.toBeInTheDocument();
});
