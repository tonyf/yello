import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { Connection, OwnerScopeAgent } from "@/lib/api-types";
import { connectionsModalNavigation } from "@/lib/connections-modal-navigation";

const mocks = vi.hoisted(() => ({
	createChat: vi.fn().mockResolvedValue({ id: "chat-1" }),
	navigate: vi.fn(),
	profile: vi.fn(),
	remove: vi.fn().mockResolvedValue({}),
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => options,
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => mocks.navigate,
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));
vi.mock("@/lib/discovery-queries", () => ({
	useCreateAgentChat: () => ({ mutateAsync: mocks.createChat, isPending: false }),
	useRemoveDiscoveryConnection: () => ({ mutateAsync: mocks.remove, isPending: false }),
}));
vi.mock("@/lib/queries", () => ({
	useProfile: (...args: unknown[]) => {
		mocks.profile(...args);
		return {
			data: {
				profile: { userId: "peer-1", name: "Bob", username: "bob", image: null },
				agents: [
					{
						agentId: "peer-agent",
						name: "Peer agent",
						username: "helper",
						description: null,
						image: null,
						visibility: "public",
						organizationId: null,
					},
				],
			},
			isPending: false,
		};
	},
}));

const { ConnectionCard, OwnerAgentsCard } = await import("./connections");

describe("connections modal navigation", () => {
	test("replaces the current entry for both modal open states", () => {
		expect(connectionsModalNavigation.open("add")).toEqual({
			search: { modal: "add" },
			replace: true,
		});
		expect(connectionsModalNavigation.open("requests")).toEqual({
			search: { modal: "requests", tab: "incoming" },
			replace: true,
		});
	});

	test("replaces modal state when changing request tabs and closing", () => {
		expect(connectionsModalNavigation.tab("outgoing")).toEqual({
			search: { modal: "requests", tab: "outgoing" },
			replace: true,
		});
		expect(connectionsModalNavigation.close()).toEqual({ search: {}, replace: true });
	});
});

function ownedAgent(agentId: string, isPublic: boolean): OwnerScopeAgent {
	return {
		agentId,
		name: agentId === "private-source" ? "Private source" : "Private peer",
		username: agentId,
		description: null,
		image: null,
		kind: "persistent",
		lastActiveAt: null,
		visibility: isPublic ? "public" : "private",
		organizationId: null,
	};
}

function connection(overrides: Partial<Connection> = {}): Connection {
	return {
		connectionId: null,
		organizationId: "00000000-0000-4000-8000-000000000010",
		createdAt: "2026-08-21T00:00:00.000Z",
		canStartCrossOwnerChat: true,
		peer: {
			id: "00000000-0000-4000-8000-000000000001",
			name: "Bob",
			username: "bob",
			displayUsername: "Bob",
			image: null,
			public: true,
		},
		...overrides,
	};
}

describe("same-owner chat creation", () => {
	test("offers private owned agents to each other", async () => {
		const source = ownedAgent("private-source", false);
		const peer = ownedAgent("private-peer", false);
		const user = userEvent.setup();

		render(<OwnerAgentsCard agents={[source, peer]} sourceAgent={source} />);
		await user.click(screen.getByRole("button", { name: "Chat" }));

		expect(mocks.createChat).toHaveBeenCalledWith({
			sourceAgentId: "private-source",
			peerAgentId: "private-peer",
		});
		await waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/chats", search: { chat: "chat-1" } }),
		);
	});
});

describe("raw connection cards", () => {
	test("loads visible peer agents through an exact profile projection", () => {
		render(<ConnectionCard connection={connection()} sourceAgentId="source-agent" viewerId="viewer-1" />);

		expect(screen.getByText("Bob")).toBeInTheDocument();
		expect(screen.getByText("Peer agent")).toBeInTheDocument();
		expect(screen.getByText("Connected through your organization")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Remove connection" })).not.toBeInTheDocument();
		expect(mocks.profile).toHaveBeenCalledWith("bob", { enabled: true, viewerId: "viewer-1" });
	});

	test("only direct connection rows expose removal", () => {
		render(
			<ConnectionCard
				connection={connection({ connectionId: "00000000-0000-4000-8000-000000000020" })}
				sourceAgentId={null}
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByRole("button", { name: "Remove connection" })).toBeInTheDocument();
	});
});
