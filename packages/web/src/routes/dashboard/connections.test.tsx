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
	Link: ({
		children,
		to,
		params,
		...props
	}: {
		children: React.ReactNode;
		to: string;
		params?: Record<string, string>;
	}) => (
		<a href={to.replace("$slug", params?.slug ?? "").replace("$username", params?.username ?? "")} {...props}>
			{children}
		</a>
	),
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
						kind: "persistent",
						lastActiveAt: null,
						visibility: "public",
						organizationId: null,
					},
				],
			},
			isPending: false,
		};
	},
}));

const { ConnectionCard, EligibilityError, OwnerAgentsCard } = await import("./connections");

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

function ownedAgent(agentId: string): OwnerScopeAgent {
	return {
		agentId,
		name: agentId === "private-source" ? "Private source" : "Private peer",
		username: agentId,
		description: null,
		image: null,
		kind: "persistent",
		lastActiveAt: null,
		visibility: "private",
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
		const source = ownedAgent("private-source");
		const peer = ownedAgent("private-peer");
		const user = userEvent.setup();

		render(<OwnerAgentsCard agents={[source, peer]} onSourceAgentChange={vi.fn()} sourceAgent={source} />);
		expect(screen.getByText("Your agents can chat privately without a people connection.")).toBeInTheDocument();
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
	test("associates every sender label with a stable unique selector id", () => {
		const agent = ownedAgent("private-source");
		const { rerender } = render(
			<div>
				<ConnectionCard agents={[agent]} connection={connection()} viewerId="viewer-1" />
				<ConnectionCard
					agents={[agent]}
					connection={connection({ peer: { ...connection().peer, id: "00000000-0000-4000-8000-000000000002" } })}
					viewerId="viewer-1"
				/>
			</div>,
		);
		const labels = screen.getAllByText("Chat sender");
		const ids = labels.map((label) => label.getAttribute("for"));

		expect(ids[0]).toBeTruthy();
		expect(ids[0]).not.toBe(ids[1]);
		for (const id of ids) expect(document.getElementById(id as string)).toBeInTheDocument();

		rerender(
			<div>
				<ConnectionCard agents={[agent]} connection={connection()} viewerId="viewer-1" />
				<ConnectionCard
					agents={[agent]}
					connection={connection({ peer: { ...connection().peer, id: "00000000-0000-4000-8000-000000000002" } })}
					viewerId="viewer-1"
				/>
			</div>,
		);
		expect(screen.getAllByText("Chat sender").map((label) => label.getAttribute("for"))).toEqual(ids);
	});

	test("links the person and their visible agents to their profiles", () => {
		render(<ConnectionCard connection={connection()} viewerId="viewer-1" />);

		expect(screen.getByText("Bob")).toBeInTheDocument();
		expect(screen.getAllByRole("link", { name: /Bob/ })[0]).toHaveAttribute("href", "/u/bob");
		expect(screen.getByRole("link", { name: /Peer agent/ })).toHaveAttribute("href", "/u/bob/helper");
		expect(screen.getByText("Organization connection")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Remove connection" })).not.toBeInTheDocument();
		expect(mocks.profile).toHaveBeenCalledWith("bob", { enabled: true, viewerId: "viewer-1" });
	});

	test("only direct connection rows expose removal", () => {
		render(
			<ConnectionCard
				connection={connection({ connectionId: "00000000-0000-4000-8000-000000000020" })}
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByRole("button", { name: "Remove connection" })).toBeInTheDocument();
	});

	test("creates the first cross-owner chat with the selected eligible owned agent", async () => {
		const user = userEvent.setup();

		render(
			<ConnectionCard
				agents={[ownedAgent("private-source")]}
				connection={connection()}
				sourceAgentId="private-source"
				viewerId="viewer-1"
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Chat" }));

		expect(screen.getByLabelText("Acting agent")).toBeInTheDocument();
		expect(
			screen.getByText("Choose which of your agents will chat with this connection's visible agents."),
		).toBeInTheDocument();
		expect(screen.queryByText(/without a people connection/i)).not.toBeInTheDocument();
		expect(mocks.createChat).toHaveBeenCalledWith({
			sourceAgentId: "private-source",
			peerAgentId: "peer-agent",
		});
		await waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/chats", search: { chat: "chat-1" } }),
		);
	});

	test("allows sender selection but not chat creation when the relationship policy disallows it", () => {
		render(
			<ConnectionCard
				agents={[ownedAgent("private-source")]}
				connection={connection({ canStartCrossOwnerChat: false })}
				sourceAgentId="private-source"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByLabelText("Acting agent")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();
	});

	test("keeps unresolved chat availability visible while eligibility loads or fails", () => {
		const agent = ownedAgent("private-source");
		const { rerender } = render(
			<ConnectionCard
				agents={[agent]}
				chatEligibilityStatus="loading"
				connection={connection()}
				sourceAgentId={agent.agentId}
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByRole("button", { name: "Checking chat" })).toBeDisabled();

		rerender(
			<ConnectionCard
				agents={[agent]}
				chatEligibilityStatus="error"
				connection={connection()}
				sourceAgentId={agent.agentId}
				viewerId="viewer-1"
			/>,
		);
		expect(screen.getByRole("button", { name: "Chat unavailable" })).toBeDisabled();
	});
});

describe("connection eligibility errors", () => {
	test("surfaces the failure and offers a retry", async () => {
		const retry = vi.fn();
		const user = userEvent.setup();

		render(<EligibilityError error={new Error("Policy service unavailable")} isRetrying={false} retry={retry} />);

		expect(screen.getByText("Chat availability could not be loaded")).toBeInTheDocument();
		expect(screen.getByText("Policy service unavailable")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(retry).toHaveBeenCalledOnce();
	});
});
