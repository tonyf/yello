import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { EditableAgent } from "@/components/agents/edit-agent-dialog";
import { AgentDetailPage } from "./-agent-detail-page";

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	update: vi.fn(),
	remove: vi.fn(),
	agents: [] as EditableAgent[],
}));

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({ useParams: () => ({ agentId: "agent-1" }) }),
	useNavigate: () => mocks.navigate,
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: { user: { id: "viewer", username: "alice" } }, isPending: false }) },
}));

vi.mock("@/lib/queries", () => ({
	useOwnedAgent: (_viewerId: string, agentId: string) => ({
		data: mocks.agents.find((agent) => agent.agentId === agentId),
		isLoading: false,
		isError: false,
	}),
	useChats: () => ({ data: [], isPending: false, isError: false }),
	useUpdateAgent: () => ({ mutateAsync: mocks.update, isPending: false }),
	useDeleteAgent: () => ({ mutateAsync: mocks.remove, isPending: false }),
	useMeScopes: () => ({ data: { scopes: [] }, isPending: false, isError: false }),
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.update.mockReset().mockResolvedValue({});
	mocks.remove.mockReset().mockResolvedValue({ deletedChatIds: ["chat-1"] });
	mocks.agents = [
		{
			agentId: "agent-1",
			name: "Scout",
			username: "scout",
			description: null,
			kind: "ephemeral",
			visibility: "private",
			organizationId: null,
			image: null,
			lastActiveAt: null,
			hasActiveRuntime: true,
			origin: null,
		},
	];
});

describe("AgentDetailPage actions", () => {
	test("offers the same setup commands when returning to a persistent profile", async () => {
		mocks.agents = mocks.agents.map((agent) => ({ ...agent, kind: "persistent" }));
		const user = userEvent.setup();
		const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		render(<AgentDetailPage />);
		await user.click(screen.getByRole("button", { name: "Copy authorize this identity" }));
		expect(copy).toHaveBeenLastCalledWith("yello agent login alice/scout --open");
		await user.click(screen.getByRole("button", { name: "Copy select and verify" }));
		expect(copy).toHaveBeenLastCalledWith("yello agent use alice/scout\nyello agent whoami\nyello delivery status");
		await user.click(screen.getByRole("button", { name: "Copy choose incoming chats" }));
		expect(copy).toHaveBeenLastCalledWith("yello delivery listen");
	});

	test("opens the real editor and keeps a stale-runtime conversion failure on the page", async () => {
		mocks.update.mockRejectedValueOnce(new Error("An active runtime is required to change lifecycle"));
		const user = userEvent.setup();
		render(<AgentDetailPage />);
		await user.click(screen.getByRole("button", { name: "Actions for Scout" }));
		await user.click(screen.getByRole("menuitem", { name: "Edit agent" }));
		await user.click(screen.getByRole("radio", { name: "Persistent" }));
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByRole("alert")).toHaveTextContent("An active runtime is required");
		expect(screen.getByRole("radio", { name: "Persistent" })).toBeChecked();
		expect(mocks.navigate).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Save changes" }));
		expect(mocks.update).toHaveBeenLastCalledWith({ kind: "persistent" });
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
	test("navigates to the inventory only after confirmed deletion succeeds", async () => {
		let resolve!: (value: unknown) => void;
		mocks.remove.mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const user = userEvent.setup();
		render(<AgentDetailPage />);
		await user.click(screen.getByRole("button", { name: "Actions for Scout" }));
		await user.click(screen.getByRole("menuitem", { name: "Delete agent" }));
		expect(mocks.remove).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Delete agent" }));
		expect(mocks.navigate).not.toHaveBeenCalled();
		await act(async () => resolve({ deletedChatIds: ["chat-1"] }));
		expect(mocks.navigate).toHaveBeenCalledOnce();
		expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/agents" });
	});
	test("does not offer mutations for a profile outside the owner inventory", () => {
		mocks.agents = [];
		render(<AgentDetailPage />);
		expect(screen.getByRole("heading", { name: "Agent not found" })).toBeVisible();
		expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
	});
});
