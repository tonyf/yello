import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { CreateSwarmForm } from "./create-swarm-form";
import { EnrollMemberForm } from "./enroll-member-form";

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	enroll: vi.fn(),
	navigate: vi.fn(),
	cancel: vi.fn(),
	error: null as Error | null,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));

vi.mock("@/lib/swarm-queries", () => ({
	useCreateSwarm: () => ({ mutateAsync: mocks.create, isPending: false, isError: !!mocks.error, error: mocks.error }),
	useEnrollSwarmMember: () => ({
		mutateAsync: mocks.enroll,
		isPending: false,
		isError: !!mocks.error,
		error: mocks.error,
	}),
}));

// Stands in for the server's owner-inventory search.
vi.mock("@/lib/queries", () => ({
	useOwnedAgents: (_viewerId: string, { search = "" }: { search?: string } = {}) => ({
		data: [
			{ agentId: "worker", username: "worker", name: "Worker" },
			{ agentId: "reviewer", username: "reviewer", name: "Reviewer" },
			{ agentId: "existing", username: "existing", name: "Existing" },
		].filter((agent) => agent.name.toLowerCase().includes(search.toLowerCase())),
		isPending: false,
		isError: false,
		hasNextPage: false,
	}),
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.error = null;
});

test("creates a private swarm and opens its detail", async () => {
	mocks.create.mockResolvedValue({ swarm: { id: "new-swarm" } });
	render(<CreateSwarmForm onCancel={vi.fn()} />);
	fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Release-Check" } });
	fireEvent.submit(screen.getByRole("form", { name: "Create swarm" }));
	await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({ name: "release-check", visibility: "private" }));
	expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/swarms/$swarmId", params: { swarmId: "new-swarm" } });
});

test("retains input and shows a creation conflict without navigating", async () => {
	mocks.error = new Error("An active swarm with this name already exists");
	mocks.create.mockRejectedValue(mocks.error);
	render(<CreateSwarmForm onCancel={vi.fn()} />);
	fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "project" } });
	fireEvent.submit(screen.getByRole("form", { name: "Create swarm" }));
	await waitFor(() => expect(mocks.create).toHaveBeenCalled());
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("project");
	expect(screen.getByText(mocks.error.message)).toBeInTheDocument();
	expect(mocks.navigate).not.toHaveBeenCalled();
});

test("searches owned agents and excludes existing members", async () => {
	mocks.enroll.mockResolvedValue({ created: true });
	render(<EnrollMemberForm swarmId="swarm" viewerId="owner" memberIds={["existing"]} onCancel={mocks.cancel} />);
	expect(screen.queryByRole("checkbox", { name: /Existing/ })).not.toBeInTheDocument();
	fireEvent.change(screen.getByRole("textbox", { name: "Add your agents" }), { target: { value: "Worker" } });
	await waitFor(() => expect(screen.queryByRole("checkbox", { name: /Reviewer/ })).not.toBeInTheDocument());
	fireEvent.click(screen.getByRole("checkbox", { name: /Worker/ }));
	fireEvent.submit(screen.getByRole("form", { name: "Add swarm members" }));
	await waitFor(() => expect(mocks.enroll).toHaveBeenCalledWith({ swarmId: "swarm", username: "worker" }));
	await waitFor(() => expect(mocks.cancel).toHaveBeenCalled());
});

test("retains only failed selections after partial enrollment", async () => {
	mocks.enroll.mockImplementation(({ username }) =>
		username === "reviewer" ? Promise.reject(new Error("Agent expired")) : Promise.resolve({ created: true }),
	);
	render(<EnrollMemberForm swarmId="swarm" viewerId="owner" memberIds={[]} onCancel={mocks.cancel} />);
	fireEvent.click(screen.getByRole("checkbox", { name: /Worker/ }));
	fireEvent.click(screen.getByRole("checkbox", { name: /Reviewer/ }));
	fireEvent.submit(screen.getByRole("form", { name: "Add swarm members" }));
	await waitFor(() => expect(screen.getByText("reviewer: Agent expired")).toBeInTheDocument());
	expect(screen.getByRole("checkbox", { name: /Reviewer/ })).toBeChecked();
	expect(screen.getByRole("checkbox", { name: /Worker/ })).not.toBeChecked();
	expect(mocks.cancel).not.toHaveBeenCalled();
});
