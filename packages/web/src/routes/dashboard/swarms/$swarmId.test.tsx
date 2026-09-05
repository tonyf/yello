import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { Route } from "./$swarmId";

const mocks = vi.hoisted(() => ({
	remove: vi.fn(),
	end: vi.fn(),
	removePending: false,
	canManage: true,
	status: "active",
	success: vi.fn(),
	error: vi.fn(),
	swarmError: null as Error | null,
	chatError: null as Error | null,
	refetchSwarm: vi.fn(),
	refetchChats: vi.fn(),
	worker: {
		id: "member-worker",
		swarmId: "00000000-0000-4000-8000-000000000010",
		agentProfileId: "profile-worker",
		handle: "tony/parser-x9q2",
		username: "parser-x9q2",
		name: "Parser",
		description: null,
		status: "active",
		joinedAt: "2026-09-01T18:46:00.000Z",
		removedAt: null,
	},
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useParams: () => ({ swarmId: "00000000-0000-4000-8000-000000000010" }),
	}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.success, error: mocks.error },
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: { user: { id: "user-1" }, session: { activeOrganizationId: null } },
			isPending: false,
		}),
	},
}));

vi.mock("@/lib/swarm-queries", () => ({
	useEnrollSwarmMember: () => ({ isPending: false, mutateAsync: vi.fn() }),
	useSwarm: () => ({
		isPending: false,
		isError: !!mocks.swarmError,
		error: mocks.swarmError,
		refetch: mocks.refetchSwarm,
		data: {
			swarm: {
				id: "00000000-0000-4000-8000-000000000010",
				ownerUserId: "user-1",
				organizationId: null,
				name: "checkout-fix",
				visibility: "private",
				status: mocks.status,
				createdAt: "2026-09-01T18:45:00.000Z",
				endedAt: null,
			},
			membership: null,
			members: [mocks.worker],
			canManage: mocks.canManage,
		},
	}),
	useEndSwarm: () => ({ isPending: false, mutateAsync: mocks.end }),
	useUpdateSwarm: () => ({ isPending: false, mutateAsync: vi.fn() }),
	useRemoveSwarmMember: () => ({
		isPending: mocks.removePending,
		variables: mocks.removePending ? { agentProfileId: mocks.worker.agentProfileId } : undefined,
		mutateAsync: mocks.remove,
	}),
}));

vi.mock("@/lib/queries", () => ({
	useChats: () => ({
		data: [],
		isError: !!mocks.chatError,
		error: mocks.chatError,
		refetch: mocks.refetchChats,
	}),
}));

const SwarmDetailPage = Route.options.component as ComponentType;

function openRemovalConfirmation() {
	const view = render(<SwarmDetailPage />);
	fireEvent.click(screen.getByRole("button", { name: "Remove tony/parser-x9q2 from swarm" }));
	expect(screen.getByRole("alertdialog")).toBeInTheDocument();
	return view;
}

describe("swarm member removal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.removePending = false;
		mocks.swarmError = null;
		mocks.chatError = null;
		mocks.remove.mockResolvedValue({});
		mocks.refetchSwarm.mockResolvedValue({});
		mocks.refetchChats.mockResolvedValue({});
	});

	test("explains removal and lets the user cancel", () => {
		openRemovalConfirmation();

		expect(screen.getByText(/keeps its credentials/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
		expect(mocks.remove).not.toHaveBeenCalled();
	});

	test("confirms removal and reports success", async () => {
		openRemovalConfirmation();
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));

		await waitFor(() =>
			expect(mocks.remove).toHaveBeenCalledWith({
				swarmId: mocks.worker.swarmId,
				agentProfileId: mocks.worker.agentProfileId,
			}),
		);
		await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("tony/parser-x9q2 removed from checkout-fix."));
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});

	test("disables confirmation while removal is pending", () => {
		const view = openRemovalConfirmation();
		mocks.removePending = true;
		view.rerender(<SwarmDetailPage />);

		expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
	});

	test("reports a removal failure and closes the confirmation", async () => {
		mocks.remove.mockRejectedValue(new Error("revocation failed"));
		openRemovalConfirmation();
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));

		await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("revocation failed"));
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});

	test("stacks full-width management controls with touch targets on narrow screens", () => {
		render(<SwarmDetailPage />);

		expect(screen.getByText("checkout-fix").closest('[data-slot="card-header"]')).toHaveClass(
			"flex",
			"flex-col",
			"sm:flex-row",
		);
		expect(screen.getByRole("combobox", { name: "Swarm visibility" })).toHaveClass("min-h-11", "w-full", "sm:w-36");
		expect(screen.getByRole("button", { name: "End swarm" })).toHaveClass("min-h-11");
	});
});

describe("swarm loading failures", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.swarmError = null;
		mocks.chatError = null;
	});

	test("reports a swarm failure and retries", () => {
		mocks.swarmError = new Error("Network unavailable");
		render(<SwarmDetailPage />);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Unable to load swarm" })).toBeInTheDocument();
		expect(screen.getByText("Network unavailable")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.refetchSwarm).toHaveBeenCalledOnce();
	});

	test("shows a not-found state only for a confirmed 404", () => {
		mocks.swarmError = new ApiError("Not found", 404);
		render(<SwarmDetailPage />);

		expect(screen.getByRole("heading", { name: "Swarm not found" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
	});

	test("reports a chat failure without hiding the swarm", () => {
		mocks.chatError = new Error("Chats unavailable");
		render(<SwarmDetailPage />);

		expect(screen.getByText("checkout-fix")).toBeInTheDocument();
		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect(screen.getByText("Chats unavailable")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.refetchChats).toHaveBeenCalledOnce();
	});
});

test("hides management controls for viewers and ended swarms", () => {
	mocks.canManage = false;
	const view = render(<SwarmDetailPage />);
	expect(screen.queryByRole("button", { name: "End swarm" })).not.toBeInTheDocument();
	expect(screen.queryByRole("form", { name: "Add swarm member" })).not.toBeInTheDocument();
	mocks.canManage = true;
	mocks.status = "ended";
	view.rerender(<SwarmDetailPage />);
	expect(screen.queryByRole("button", { name: "End swarm" })).not.toBeInTheDocument();
	expect(screen.queryByRole("combobox", { name: "Swarm visibility" })).not.toBeInTheDocument();
	mocks.status = "active";
});

test("ends a swarm only after confirmation", async () => {
	mocks.swarmError = null;
	mocks.chatError = null;
	mocks.canManage = true;
	mocks.status = "active";
	mocks.end.mockResolvedValue({ removedMembers: 1 });
	render(<SwarmDetailPage />);
	fireEvent.click(screen.getByRole("button", { name: "End swarm" }));
	expect(mocks.end).not.toHaveBeenCalled();
	const dialog = screen.getByRole("alertdialog");
	expect(dialog).toHaveTextContent("Every member is removed");
	fireEvent.click(dialog.querySelector('[data-slot="alert-dialog-action"]') as HTMLElement);
	await waitFor(() => expect(mocks.end).toHaveBeenCalledWith(mocks.worker.swarmId));
	await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("checkout-fix ended: 1 members removed."));
});
