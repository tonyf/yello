import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DeviceApprovePage } from "@/routes/device/-approve-page";

const mocks = vi.hoisted(() => ({
	resolve: vi.fn(),
	pendingArgs: vi.fn(),
	search: { agent_id: "agent-1", code: "ABCD-1234", user_code: undefined as string | undefined },
	session: {
		user: { id: "user-1", name: "Alice", email: "alice@example.com", username: "alice" },
	},
	pending: {
		data: {
			agent_id: "agent-1",
			name: "Local Runtime",
			host_id: "host-1",
			status: "pending_approval",
			mode: "delegated",
			agent_capability_grants: [
				{ capability: "chats:list", status: "pending" },
				{ capability: "contacts:list", status: "pending" },
			],
		},
		isPending: false,
		error: null as Error | null,
	},
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({
		useSearch: () => mocks.search,
		useRouteContext: () => ({ session: mocks.session }),
	}),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { getSession: vi.fn() },
}));

vi.mock("@/lib/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/queries")>();
	return {
		...actual,
		usePendingAgentAuth: (agentId: string, userCode: string) => {
			mocks.pendingArgs(agentId, userCode);
			return mocks.pending;
		},
		useResolveAgentAuthRequest: () => ({ mutateAsync: mocks.resolve, isPending: false }),
	};
});

describe("DeviceApprovePage", () => {
	beforeEach(() => {
		mocks.resolve.mockReset();
		mocks.pendingArgs.mockClear();
		mocks.toast.success.mockReset();
		mocks.toast.error.mockReset();
		mocks.toast.info.mockReset();
		mocks.pending.error = null;
	});

	test("renders the pending agent and its requested capabilities", () => {
		render(<DeviceApprovePage />);
		expect(screen.getByText("Local Runtime")).toBeInTheDocument();
		expect(screen.getByText("ABCD-1234")).toBeInTheDocument();
		expect(screen.getByText("chats:list")).toBeInTheDocument();
		expect(screen.getByText("contacts:list")).toBeInTheDocument();
		expect(screen.getByText("Signed in as Alice (alice@example.com)")).toBeInTheDocument();
		expect(mocks.pendingArgs).toHaveBeenCalledWith("agent-1", "ABCD-1234");
	});

	test("approves through the agent-auth plugin with the requested capabilities", async () => {
		const user = userEvent.setup();
		mocks.resolve.mockResolvedValue({ status: "approved" });
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(screen.getByText("Agent Connected")).toBeInTheDocument());
		expect(mocks.resolve).toHaveBeenCalledWith({
			agentId: "agent-1",
			userCode: "ABCD-1234",
			action: "approve",
			capabilities: ["chats:list", "contacts:list"],
		});
	});

	test("denies through the agent-auth plugin without capabilities", async () => {
		const user = userEvent.setup();
		mocks.resolve.mockResolvedValue({ status: "denied" });
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Deny" }));

		await waitFor(() => expect(screen.getByText("Request Denied")).toBeInTheDocument());
		expect(mocks.resolve).toHaveBeenCalledWith({
			agentId: "agent-1",
			userCode: "ABCD-1234",
			action: "deny",
		});
	});

	test("surfaces a decision failure without leaving the page", async () => {
		const user = userEvent.setup();
		mocks.resolve.mockRejectedValue(new Error("Device code expired"));
		render(<DeviceApprovePage />);

		await user.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => expect(screen.getAllByText("Device code expired").length).toBeGreaterThan(0));
		expect(mocks.toast.error).toHaveBeenCalledWith("Device code expired");
		expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
	});

	test("shows the pending lookup error for a stale approval link", () => {
		mocks.pending.error = new Error("Runtime request not found or expired");
		render(<DeviceApprovePage />);
		expect(screen.getByText("ABCD-1234")).toBeInTheDocument();
		expect(screen.getByText("Runtime request not found or expired")).toBeInTheDocument();
	});
});
