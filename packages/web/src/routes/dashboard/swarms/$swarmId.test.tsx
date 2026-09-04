import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { Route } from "./$swarmId";

const mocks = vi.hoisted(() => ({
	remove: vi.fn(),
	removePending: false,
	success: vi.fn(),
	error: vi.fn(),
	swarmError: null as Error | null,
	chatError: null as Error | null,
	refetchSwarm: vi.fn(),
	fetchNextPage: vi.fn(),
	hasNextPage: false,
	isFetchingNextPage: false,
	isFetchNextPageError: false,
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
		useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }),
	},
}));

vi.mock("@/lib/queries", () => ({
	useSwarm: () => ({
		isPending: false,
		isError: !!mocks.swarmError,
		error: mocks.swarmError,
		refetch: mocks.refetchSwarm,
		fetchNextPage: mocks.fetchNextPage,
		hasNextPage: mocks.hasNextPage,
		isFetchingNextPage: mocks.isFetchingNextPage,
		isFetchNextPageError: mocks.isFetchNextPageError,
		data: {
			pages: [
				{
					swarm: {
						id: "00000000-0000-4000-8000-000000000010",
						ownerUserId: "user-1",
						organizationId: null,
						name: "checkout-fix",
						visibility: "private",
						status: "active",
						createdAt: "2026-09-01T18:45:00.000Z",
						endedAt: null,
					},
					membership: null,
					members: [mocks.worker],
					canManage: true,
					pagination: { page: 1, pageSize: 50, hasMore: mocks.hasNextPage },
				},
			],
			pageParams: [1],
		},
	}),
	useChats: () => ({
		data: [],
		isError: !!mocks.chatError,
		error: mocks.chatError,
		refetch: mocks.refetchChats,
	}),
	useEndSwarm: () => ({ isPending: false, mutateAsync: vi.fn() }),
	useUpdateSwarm: () => ({ isPending: false, mutateAsync: vi.fn() }),
	useRemoveSwarmMember: () => ({
		isPending: mocks.removePending,
		variables: mocks.removePending ? { agentProfileId: mocks.worker.agentProfileId } : undefined,
		mutateAsync: mocks.remove,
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
		mocks.hasNextPage = false;
		mocks.isFetchingNextPage = false;
		mocks.isFetchNextPageError = false;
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

	test("loads the next roster page on demand", () => {
		mocks.hasNextPage = true;
		render(<SwarmDetailPage />);

		expect(screen.getByText("1 member loaded")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Load more members" }));

		expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
	});
});

describe("swarm loading failures", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.swarmError = null;
		mocks.chatError = null;
		mocks.hasNextPage = false;
		mocks.isFetchingNextPage = false;
		mocks.isFetchNextPageError = false;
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
