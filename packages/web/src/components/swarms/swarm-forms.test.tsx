import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { CreateSwarmForm } from "./create-swarm-form";
import { EnrollMemberForm } from "./enroll-member-form";

const mocks = vi.hoisted(() => ({ create: vi.fn(), enroll: vi.fn(), navigate: vi.fn(), error: null as Error | null }));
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
test("enrolls by normalized username and clears the field on success", async () => {
	mocks.enroll.mockResolvedValue({ member: { handle: "owner/worker" }, created: true });
	render(<EnrollMemberForm swarmId="swarm" />);
	fireEvent.change(screen.getByRole("textbox", { name: "Add a member" }), { target: { value: "Worker" } });
	fireEvent.submit(screen.getByRole("form", { name: "Add swarm member" }));
	await waitFor(() => expect(mocks.enroll).toHaveBeenCalledWith({ swarmId: "swarm", username: "worker" }));
	await waitFor(() => expect(screen.getByRole("textbox", { name: "Add a member" })).toHaveValue(""));
});
test("preserves a rejected enrollment for correction", async () => {
	mocks.error = new Error("The swarm owner has no live agent with that username");
	mocks.enroll.mockRejectedValue(mocks.error);
	render(<EnrollMemberForm swarmId="swarm" />);
	fireEvent.change(screen.getByRole("textbox", { name: "Add a member" }), { target: { value: "missing" } });
	fireEvent.submit(screen.getByRole("form", { name: "Add swarm member" }));
	await waitFor(() => expect(mocks.enroll).toHaveBeenCalled());
	expect(screen.getByRole("textbox", { name: "Add a member" })).toHaveValue("missing");
	expect(screen.getByText(mocks.error.message)).toBeInTheDocument();
});
