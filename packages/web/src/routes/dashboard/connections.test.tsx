import { render as renderBare, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionRequest } from "@/components/agents/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Connection } from "@/lib/api-types";

const mocks = vi.hoisted(() => ({
	chats: vi.fn(),
	connectionsFailure: false,
	connectionsRefetch: vi.fn(),
	navigate: vi.fn(),
	profile: vi.fn(),
	profileError: false,
	remove: vi.fn().mockResolvedValue({}),
	routeComponent: undefined as React.ComponentType | undefined,
	routePage: false,
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => {
		mocks.routeComponent = options.component as React.ComponentType;
		return {
			...options,
			useNavigate: () => mocks.navigate,
			useSearch: () => ({ request: "request-1" }),
		};
	},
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
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: mocks.routePage ? { user: { id: "viewer-1" }, session: { activeOrganizationId: null } } : null,
		}),
	},
}));
vi.mock("@/lib/discovery-queries", () => ({
	useConnections: () => ({
		data: { pages: [{ data: [] }] },
		error: mocks.connectionsFailure ? new Error("Connections service unavailable") : null,
		fetchNextPage: vi.fn(),
		hasNextPage: false,
		isFetchNextPageError: false,
		isFetching: false,
		isFetchingNextPage: false,
		isPending: false,
		refetch: mocks.connectionsRefetch,
	}),
	useRemoveDiscoveryConnection: () => ({ mutateAsync: mocks.remove, isPending: false }),
}));
vi.mock("@/components/connections/add-connection-dialog", () => ({
	AddConnectionDialog: () => null,
}));
vi.mock("@/components/connections/connection-requests-dialog", () => ({
	ConnectionRequestsDialog: () => null,
}));
vi.mock("@/components/connections/request-detail", () => ({
	RequestDetail: ({ request }: { request: ConnectionRequest }) => (
		<section aria-label="Selected connection request">Request details for {request.fromUser.name}</section>
	),
}));
vi.mock("@/lib/queries", () => ({
	useConnectionRequests: (direction: string) => ({
		data: mocks.routePage && direction === "incoming" ? [request()] : [],
		error: null,
		isFetching: false,
		isPending: false,
		refetch: vi.fn(),
	}),
	useOrganizations: () => ({ data: [] }),
	useProfile: (...args: unknown[]) => {
		mocks.profile(...args);
		return {
			data: mocks.profileError
				? undefined
				: {
						profile: { userId: "peer-1", name: "Bob", username: "bob", image: null },
						agents: [
							{
								agentId: "peer-agent",
								name: "Peer agent",
								username: "helper",
								description: "Coordinates research and turns findings into concise briefs.",
								image: null,
								kind: "persistent",
								lastActiveAt: null,
								visibility: "public",
								organizationId: null,
							},
						],
					},
			isError: mocks.profileError,
			isPending: false,
		};
	},
	useChats: (...args: unknown[]) => {
		mocks.chats(...args);
		return {
			data: [
				{
					id: "chat-1",
					agentAId: "owned-agent",
					agentBId: "hidden-peer-agent",
					createdAt: "2026-08-22T00:00:00.000Z",
					agentA: { id: "owned-agent", userId: "viewer-1", name: "My agent", username: "mine", image: null },
					agentB: {
						id: "hidden-peer-agent",
						userId: "00000000-0000-4000-8000-000000000001",
						name: "Peer agent",
						username: "helper",
						image: null,
					},
				},
			],
			isPending: false,
			isError: false,
		};
	},
}));

function render(ui: React.ReactElement) {
	return renderBare(<TooltipProvider>{ui}</TooltipProvider>);
}

await import("./connections");
const ConnectionsPage = mocks.routeComponent;
if (!ConnectionsPage) throw new Error("Connections route component was not registered");
const { PersonDetail } = await import("@/components/connections/person-detail");
const { PeopleList } = await import("@/components/connections/people-list");

beforeEach(() => {
	mocks.profileError = false;
	mocks.connectionsFailure = false;
	mocks.routePage = false;
});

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

function request(overrides: Partial<ConnectionRequest> = {}): ConnectionRequest {
	return {
		id: "request-1",
		direction: "incoming",
		fromUserId: "00000000-0000-4000-8000-000000000002",
		toUserId: "00000000-0000-4000-8000-000000000003",
		proposedByAgentId: null,
		fromUser: { id: "00000000-0000-4000-8000-000000000002", username: "alice", name: "Alice", image: null },
		toUser: { id: "00000000-0000-4000-8000-000000000003", username: "me", name: "Me", image: null },
		proposedByAgent: null,
		reason: null,
		policy: null,
		status: "pending",
		createdAt: "2026-08-21T00:00:00.000Z",
		sendApprovedAt: "2026-08-21T00:00:00.000Z",
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
		...overrides,
	};
}

describe("person detail", () => {
	test("presents the connection as the profile with useful agents and shared activity", () => {
		render(
			<PersonDetail
				connection={connection()}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByRole("heading", { name: "Bob" })).toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "View Bob's profile" })).not.toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
		expect(screen.getByText("Coordinates research and turns findings into concise briefs.")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open details for Peer agent" })).toHaveAttribute(
			"href",
			"/u/bob/helper",
		);
		expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open chat between My agent and Peer agent" })).toHaveAttribute(
			"href",
			"/dashboard/chats",
		);
		expect(screen.getByText("Via Acme")).toBeInTheDocument();
		expect(screen.queryByText(/Connected/)).not.toBeInTheDocument();
		expect(screen.queryByText(/8\/21\/2026/)).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
		expect(mocks.profile).toHaveBeenCalledWith("bob", { enabled: true, viewerId: "viewer-1" });
		expect(mocks.chats).toHaveBeenCalledWith(undefined, {
			peerUserId: "00000000-0000-4000-8000-000000000001",
			viewerId: "viewer-1",
		});
	});

	test("loads chat activity for a connected person without a handle", () => {
		render(
			<PersonDetail
				connection={connection({
					peer: {
						...connection().peer,
						username: null,
						displayUsername: null,
					},
				})}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(mocks.chats).toHaveBeenCalledWith(undefined, {
			peerUserId: "00000000-0000-4000-8000-000000000001",
			viewerId: "viewer-1",
		});
		expect(screen.getByRole("link", { name: "Open chat between My agent and Peer agent" })).toBeInTheDocument();
	});

	test("keeps loaded chats visible when the profile lookup fails", () => {
		mocks.profileError = true;

		render(
			<PersonDetail
				connection={connection()}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByText("Agents could not be loaded. Refresh the page to try again.")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open chat between My agent and Peer agent" })).toBeInTheDocument();
		expect(
			screen.queryByText("Agent activity could not be loaded. Refresh the page to try again."),
		).not.toBeInTheDocument();
	});

	test("only direct connections expose removal", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<PersonDetail
				connection={connection({ connectionId: "00000000-0000-4000-8000-000000000020" })}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByText("Direct · Via Acme")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "More actions" }));
		await user.click(await screen.findByRole("menuitem", { name: "Remove connection" }));
		expect(screen.getByText(/remain connected through your shared organization/)).toBeInTheDocument();
	});
});

describe("people list", () => {
	test("pins pending requests above people and reports the selection", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const onSelect = vi.fn();
		render(
			<PeopleList
				connectionError={null}
				connections={[connection()]}
				hasNextPage={false}
				isFetchingNextPage={false}
				isPending={false}
				onAddContact={() => undefined}
				onLoadMore={() => undefined}
				onRetryConnections={() => undefined}
				onRetryRequests={() => undefined}
				onSearchChange={() => undefined}
				onSelect={onSelect}
				onViewRequestHistory={() => undefined}
				organizationName="Acme"
				requestError={null}
				requests={[request()]}
				search=""
				selected={null}
			/>,
		);

		const requestsGroup = screen.getByRole("region", { name: "Connection requests" });
		expect(requestsGroup).toHaveTextContent("Alice");
		expect(requestsGroup).toHaveTextContent("Wants to connect with you");

		await user.click(screen.getByRole("button", { name: /Alice/ }));
		expect(onSelect).toHaveBeenCalledWith({ kind: "request", id: "request-1" });

		await user.click(screen.getByRole("button", { name: /Bob/ }));
		expect(onSelect).toHaveBeenCalledWith({ kind: "person", id: "00000000-0000-4000-8000-000000000001" });
		expect(screen.getByRole("button", { name: /Bob/ })).toHaveTextContent("Via Acme");
	});

	test("hides the requests group while searching", () => {
		render(
			<PeopleList
				connectionError={null}
				connections={[]}
				hasNextPage={false}
				isFetchingNextPage={false}
				isPending={false}
				onAddContact={() => undefined}
				onLoadMore={() => undefined}
				onRetryConnections={() => undefined}
				onRetryRequests={() => undefined}
				onSearchChange={() => undefined}
				onSelect={() => undefined}
				onViewRequestHistory={() => undefined}
				organizationName={null}
				requestError={null}
				requests={[request()]}
				search="zed"
				selected={null}
			/>,
		);

		expect(screen.queryByRole("region", { name: "Connection requests" })).not.toBeInTheDocument();
		expect(screen.getByText("No matching connections")).toBeInTheDocument();
	});

	test("keeps loaded connections available when requests fail", async () => {
		const user = userEvent.setup();
		const retry = vi.fn();
		const viewHistory = vi.fn();
		render(
			<PeopleList
				connectionError={null}
				connections={[connection()]}
				hasNextPage={false}
				isFetchingNextPage={false}
				isPending={false}
				onAddContact={() => undefined}
				onLoadMore={() => undefined}
				onRetryConnections={() => undefined}
				onRetryRequests={retry}
				onSearchChange={() => undefined}
				onSelect={() => undefined}
				onViewRequestHistory={viewHistory}
				organizationName={null}
				requestError={new Error("Unavailable")}
				requests={[]}
				search=""
				selected={null}
			/>,
		);

		expect(screen.getByRole("button", { name: /Bob/ })).toBeInTheDocument();
		expect(screen.getByText("Requests unavailable")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(retry).toHaveBeenCalledOnce();
		await user.click(screen.getByRole("button", { name: "Request history" }));
		expect(viewHistory).toHaveBeenCalledOnce();
	});
});

describe("connections route", () => {
	test("keeps successful pending requests usable when connections fail", async () => {
		mocks.routePage = true;
		mocks.connectionsFailure = true;
		const user = userEvent.setup();

		render(<ConnectionsPage />);

		expect(screen.getByRole("region", { name: "Connection requests" })).toHaveTextContent("Alice");
		expect(screen.getByRole("region", { name: "Selected connection request" })).toHaveTextContent("Alice");
		expect(screen.getByText("Connections could not be loaded")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.connectionsRefetch).toHaveBeenCalledOnce();
	});
});
