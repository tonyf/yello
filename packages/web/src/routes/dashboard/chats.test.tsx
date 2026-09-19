import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Chat } from "@/components/agents/types";
import { TooltipProvider } from "@/components/ui/tooltip";

const mocks = vi.hoisted(() => ({
	component: undefined as ComponentType | undefined,
	chats: [] as Chat[],
	deleteChat: vi.fn().mockResolvedValue({}),
	navigate: vi.fn(),
	presence: vi.fn(() => ({ data: { available: false } })),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: { component: ComponentType }) => {
		mocks.component = options.component;

		return { ...options, useSearch: () => ({}) };
	},
	useNavigate: () => mocks.navigate,
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "owner" } } }) } }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));

vi.mock("@/lib/chat-activity", () => ({ useChatActivity: () => ({}) }));

vi.mock("@/lib/presence", () => ({ usePresenceSnapshots: mocks.presence }));

vi.mock("@/lib/queries", () => ({
	useChats: () => ({ data: mocks.chats, isPending: false, isError: false }),
	useOwnedAgents: () => ({ data: [{ agentId: "live-agent" }] }),
	useDeleteChat: () => ({ mutateAsync: mocks.deleteChat, isPending: false }),
}));

vi.mock("@/components/chats/chat-thread", () => ({ ChatThreadPanel: () => null }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

await import("./chats");

beforeEach(() => {
	vi.clearAllMocks();
	mocks.chats = [
		{
			id: "retained-chat",
			storage: null,
			createdAt: "2026-09-18T00:00:00.000Z",
			agentAId: "expired-agent",
			agentBId: "live-agent",
			agentA: { id: "expired-agent", userId: "owner", name: "Expired", username: "expired", image: null },
			agentB: { id: "live-agent", userId: "owner", name: "Live", username: "live", image: null },
		},
	];
});

function renderPage() {
	const Page = mocks.component!;

	return render(
		<TooltipProvider>
			<Page />
		</TooltipProvider>,
	);
}

test("deletes an owned chat with an expired participant only after confirmation", async () => {
	const user = userEvent.setup();
	renderPage();

	expect(mocks.presence).toHaveBeenCalledWith(["live-agent"]);
	await user.click(screen.getByRole("button", { name: "Delete chat" }));
	const dialog = screen.getByRole("alertdialog", { name: "Delete chat" });
	expect(within(dialog).getByRole("button", { name: "Delete" })).toBeEnabled();
	expect(mocks.deleteChat).not.toHaveBeenCalled();
	await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
	expect(mocks.deleteChat).not.toHaveBeenCalled();

	await user.click(screen.getByRole("button", { name: "Delete chat" }));
	await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
	expect(mocks.deleteChat).toHaveBeenCalledExactlyOnceWith("retained-chat");
});

test("keeps shared chats unavailable for deletion", () => {
	mocks.chats[0].agentA.userId = "peer";
	renderPage();

	expect(screen.queryByRole("button", { name: "Delete chat" })).not.toBeInTheDocument();
	expect(mocks.deleteChat).not.toHaveBeenCalled();
});
