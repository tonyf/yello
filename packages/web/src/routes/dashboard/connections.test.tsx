import { act, fireEvent, render as renderBare, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionRequest } from "@/components/agents/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Connection, OwnerScopeAgent } from "@/lib/api-types";

const mocks = vi.hoisted(() => ({
	chats: vi.fn(),
	createChat: vi.fn().mockResolvedValue({ id: "new-chat" }),
	connectionsFailure: false,
	connectionsRefetch: vi.fn(),
	connections: [] as Connection[],
	connectionEligibility: new Map<string, boolean>(),
	connectionEligibilityArgs: vi.fn(),
	connectionEligibilityError: null as Error | null,
	connectionEligibilityIsFetching: false,
	connectionEligibilityIsPending: false,
	connectionEligibilityRefetch: vi.fn(),
	connectionsArgs: vi.fn(),
	filterConnectionsOnSearch: false,
	ownerAgents: [] as OwnerScopeAgent[],
	ownerAgentsError: null as Error | null,
	ownerAgentsRefetch: vi.fn(),
	ownedAgentsArgs: vi.fn(),
	viewerId: "viewer-1" as string | null,
	viewerUsername: "me" as string | null,
	activeOrganizationId: null as string | null,
	fetchNextPage: vi.fn(),
	hasNextPage: false,
	isFetchNextPageError: false,
	isFetchingNextPage: false,
	isConnectionsPending: false,
	isMobile: false,
	chatsPending: false,
	hasChats: true,
	hasRequest: true,
	requestDirection: "incoming" as "incoming" | "outgoing",
	requestFailureDirection: undefined as "incoming" | "outgoing" | undefined,
	pendingRequestDirection: undefined as string | undefined,
	navigate: vi.fn(),
	toastError: vi.fn(),
	profile: vi.fn(),
	profileError: false,
	profilePending: false,
	requestDialog: vi.fn(),
	requestDetail: vi.fn(),
	routeSearch: { request: "request-1" } as Record<string, string>,
	remove: vi.fn().mockResolvedValue({}),
	updatePreference: vi.fn(),
	routeComponent: undefined as React.ComponentType | undefined,
	routePage: false,
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => {
		mocks.routeComponent = options.component as React.ComponentType;

		return {
			...options,
			useNavigate: () => mocks.navigate,
			useSearch: () => mocks.routeSearch,
		};
	},
	useNavigate: () => mocks.navigate,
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

vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mocks.isMobile }));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		useSession: () => ({
			data: mocks.routePage
				? {
						user: { id: mocks.viewerId, username: mocks.viewerUsername },
						session: { activeOrganizationId: mocks.activeOrganizationId },
					}
				: null,
		}),
	},
}));

vi.mock("@/lib/discovery-queries", () => ({
	useCreateAgentChat: () => ({ mutateAsync: mocks.createChat, isPending: false }),
	useConnectionEligibility: (args: unknown) => {
		mocks.connectionEligibilityArgs(args);

		return {
			data: mocks.connectionEligibility,
			error: mocks.connectionEligibilityError,
			isError: mocks.connectionEligibilityError !== null,
			isFetching: mocks.connectionEligibilityIsFetching,
			isPending: mocks.connectionEligibilityIsPending,
			refetch: mocks.connectionEligibilityRefetch,
		};
	},
	useConnections: (args: { query: string }) => {
		mocks.connectionsArgs(args);

		return {
			data: { pages: [{ data: mocks.filterConnectionsOnSearch && args.query ? [] : mocks.connections }] },
			error: mocks.connectionsFailure ? new Error("Connections service unavailable") : null,
			fetchNextPage: mocks.fetchNextPage,
			hasNextPage: mocks.hasNextPage,
			isFetchNextPageError: mocks.isFetchNextPageError,
			isFetching: mocks.isConnectionsPending || mocks.isFetchingNextPage,
			isFetchingNextPage: mocks.isFetchingNextPage,
			isPending: mocks.isConnectionsPending,
			refetch: mocks.connectionsRefetch,
		};
	},
	useRemoveDiscoveryConnection: () => ({ mutateAsync: mocks.remove, isPending: false }),
	useConnectionPreference: () => ({
		data: { peerUserId: "peer-1", tags: [], policy: null },
		isFetching: false,
		refetch: vi.fn(),
	}),
	useUpdateConnectionPreference: () => ({ mutate: mocks.updatePreference, isPending: false }),
}));

vi.mock("@/components/connections/add-connection-dialog", () => ({
	AddConnectionDialog: ({ open }: { open: boolean }) =>
		open ? <input aria-label="Connection handle" defaultValue="" /> : null,
}));

vi.mock("@/components/connections/connection-requests-dialog", () => ({
	ConnectionRequestsDialog: (props: unknown) => {
		mocks.requestDialog(props);

		return null;
	},
}));

vi.mock("@/components/connections/request-detail", () => ({
	RequestDetail: (props: { request: ConnectionRequest; onAccepted: () => void }) => {
		mocks.requestDetail(props);

		return (
			<section aria-label="Selected connection request">Request details for {props.request.fromUser.name}</section>
		);
	},
}));

vi.mock("@/lib/queries", () => ({
	useConnectionRequests: (direction: string) => ({
		data:
			mocks.routePage && mocks.hasRequest && direction === mocks.requestDirection
				? [request({ direction: mocks.requestDirection })]
				: [],
		error: mocks.requestFailureDirection === direction ? new Error("Requests service unavailable") : null,
		isFetching: mocks.pendingRequestDirection === direction,
		isPending: mocks.pendingRequestDirection === direction,
		refetch: vi.fn(),
	}),
	useOrganizations: () => ({ data: [] }),
	useOwnedAgents: (...args: unknown[]) => {
		mocks.ownedAgentsArgs(...args);

		// Like an infinite query, a failed first page leaves no data.
		return {
			data: mocks.ownerAgentsError ? undefined : mocks.ownerAgents,
			error: mocks.ownerAgentsError,
			isPending: false,
			refetch: mocks.ownerAgentsRefetch,
		};
	},
	useProfile: (...args: unknown[]) => {
		mocks.profile(...args);
		const [handle] = args;

		return {
			data:
				mocks.profileError || mocks.profilePending || !handle
					? undefined
					: {
							profile: {
								userId: "peer-1",
								name: "Bob",
								username: "bob",
								image: null,
								bio: "I design tools that help people and agents work together with less coordination overhead.",
							},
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
			isPending: mocks.profilePending,
		};
	},
	useChats: (...args: unknown[]) => {
		mocks.chats(...args);

		return {
			data: mocks.hasChats
				? [
						{
							id: "chat-1",
							agentAId: "owned-agent",
							agentBId: "hidden-peer-agent",
							createdAt: "2026-08-22T00:00:00.000Z",
							agentA: {
								id: "owned-agent",
								userId: "viewer-1",
								name: "My agent",
								username: "mine",
								image: null,
							},
							agentB: {
								id: "hidden-peer-agent",
								userId: "00000000-0000-4000-8000-000000000001",
								name: "Peer agent",
								username: "helper",
								image: null,
							},
						},
					]
				: [],
			isPending: mocks.chatsPending,
			isError: false,
		};
	},
}));

function render(ui: React.ReactElement) {
	return renderBare(ui, { wrapper: TooltipProvider });
}

await import("./connections");

const ConnectionsPage = mocks.routeComponent;

if (!ConnectionsPage) throw new Error("Connections route component was not registered");

const { PersonDetail } = await import("@/components/connections/person-detail");

const { OwnerAgentsDetail } = await import("@/components/connections/owner-agents-detail");

const { PeopleList } = await import("@/components/connections/people-list");

beforeEach(() => {
	vi.clearAllMocks();
	mocks.profileError = false;
	mocks.profilePending = false;
	mocks.connectionsFailure = false;
	mocks.connections = [];
	mocks.filterConnectionsOnSearch = false;
	mocks.connectionEligibility = new Map();
	mocks.connectionEligibilityError = null;
	mocks.connectionEligibilityIsFetching = false;
	mocks.connectionEligibilityIsPending = false;
	mocks.ownerAgents = [];
	mocks.ownerAgentsError = null;
	mocks.viewerId = "viewer-1";
	mocks.viewerUsername = "me";
	mocks.activeOrganizationId = null;
	mocks.hasNextPage = false;
	mocks.isFetchNextPageError = false;
	mocks.isFetchingNextPage = false;
	mocks.isConnectionsPending = false;
	mocks.isMobile = false;
	mocks.chatsPending = false;
	mocks.hasChats = true;
	mocks.hasRequest = true;
	mocks.requestDirection = "incoming";
	mocks.requestFailureDirection = undefined;
	mocks.pendingRequestDirection = undefined;
	mocks.routePage = false;
	mocks.routeSearch = { request: "request-1" };
});

function connection(overrides: Partial<Connection> = {}): Connection {
	return {
		connectionId: null,
		organizationId: "00000000-0000-4000-8000-000000000010",
		hasSharedOrganization: true,
		organizationRole: "member",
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

function ownedAgent(agentId = "owned-agent"): OwnerScopeAgent {
	return {
		agentId,
		hasActiveRuntime: false,
		name: "My agent",
		username: "mine",
		description: null,
		image: null,
		kind: "persistent",
		lastActiveAt: null,
		visibility: "private",
		organizationId: null,
	};
}

function request(overrides: Partial<ConnectionRequest> = {}): ConnectionRequest {
	const base = {
		id: "request-1",
		fromUserId: "00000000-0000-4000-8000-000000000002",
		toUserId: "00000000-0000-4000-8000-000000000003",
		proposedByAgentId: null,
		fromUser: { id: "00000000-0000-4000-8000-000000000002", username: "alice", name: "Alice", image: null },
		toUser: { id: "00000000-0000-4000-8000-000000000003", username: "me", name: "Me", image: null },
		proposedByAgent: null,
		reason: null,
		status: "pending",
		createdAt: "2026-08-21T00:00:00.000Z",
		sendApprovedAt: "2026-08-21T00:00:00.000Z",
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
	};

	if (overrides.direction === "outgoing") {
		return {
			...base,
			direction: "outgoing",
			policy: null,
			...overrides,
		} as ConnectionRequest;
	}

	return {
		...base,
		direction: "incoming",
		...overrides,
	} as ConnectionRequest;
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
		expect(
			screen.getByText("I design tools that help people and agents work together with less coordination overhead."),
		).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Your connection" })).not.toBeInTheDocument();
		expect(screen.getByText("Acme · Member")).toBeInTheDocument();
		expect(document.querySelector('time[datetime="2026-08-21T00:00:00.000Z"]')).not.toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Available agents" })).toBeInTheDocument();
		expect(screen.getByText("Coordinates research and turns findings into concise briefs.")).toBeInTheDocument();
		const agentCard = screen.getByRole("article", { name: "Peer agent" });
		expect(agentCard).toBeInTheDocument();
		expect(agentCard).toHaveTextContent("@bob/helper");
		expect(screen.queryByRole("link", { name: "Open details for Peer agent" })).not.toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Agent activity" })).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open chat between My agent and Peer agent" })).toHaveAttribute(
			"href",
			"/dashboard/chats",
		);
		expect(screen.getByRole("button", { name: "More actions" })).toBeInTheDocument();
		expect(screen.queryByText(/Connected/)).not.toBeInTheDocument();
		expect(mocks.profile).toHaveBeenCalledWith("bob", { enabled: true, viewerId: "viewer-1" });
		expect(mocks.chats).toHaveBeenCalledWith(undefined, {
			peerUserId: "00000000-0000-4000-8000-000000000001",
			viewerId: "viewer-1",
		});
	});

	test("creates the first cross-owner chat with the selected owned agent", async () => {
		mocks.hasChats = false;
		const user = userEvent.setup();

		render(
			<PersonDetail
				connection={connection()}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				ownerAgents={[ownedAgent()]}
				sourceAgentId="owned-agent"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.queryByLabelText("Acting agent")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Chat" }));
		expect(screen.getByRole("dialog", { name: "Chat with Peer agent" })).toBeInTheDocument();
		expect(screen.queryByLabelText("Acting agent")).not.toBeInTheDocument();
		expect(mocks.createChat).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Start chat" }));

		expect(mocks.createChat).toHaveBeenCalledWith({
			sourceAgentId: "owned-agent",
			peerAgentId: "peer-agent",
		});
		await waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({
				to: "/dashboard/chats",
				search: { chat: "new-chat" },
			}),
		);
	});

	test("allows sender selection but not chat creation when the relationship policy disallows it", async () => {
		const user = userEvent.setup();
		render(
			<PersonDetail
				connection={connection({ canStartCrossOwnerChat: false })}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				ownerAgents={[ownedAgent()]}
				sourceAgentId="owned-agent"
				viewerId="viewer-1"
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Chat" }));
		expect(screen.getByRole("button", { name: "Start chat" })).toBeDisabled();
		expect(screen.getByText(/current sharing settings/)).toBeInTheDocument();
		expect(mocks.createChat).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByRole("button", { name: "Chat" })).toHaveFocus();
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

	test("shows cold chat loading for a connected person without a handle", () => {
		mocks.chatsPending = true;

		const { container } = render(
			<PersonDetail
				connection={connection({
					peer: { ...connection().peer, username: null, displayUsername: null },
				})}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
		expect(screen.queryByText("No chats yet")).not.toBeInTheDocument();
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
		expect(screen.getByText("Bio could not be loaded.")).toBeInTheDocument();
		expect(screen.queryByText("Bob hasn't added a bio yet.")).not.toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open chat between My agent and Peer agent" })).toBeInTheDocument();
		expect(
			screen.queryByText("Agent activity could not be loaded. Refresh the page to try again."),
		).not.toBeInTheDocument();
	});

	test("does not declare the bio empty while the profile is loading", () => {
		mocks.profilePending = true;

		render(
			<PersonDetail
				connection={connection()}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName="Acme"
				viewerId="viewer-1"
			/>,
		);

		expect(screen.getByLabelText("Loading bio")).toBeInTheDocument();
		expect(screen.queryByText("Bob hasn't added a bio yet.")).not.toBeInTheDocument();
	});

	test("does not declare an unavailable bio empty when the person has no handle", () => {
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

		expect(screen.getByText("Bio unavailable until Bob chooses a Yello handle.")).toBeInTheDocument();
		expect(screen.queryByText("Bob hasn't added a bio yet.")).not.toBeInTheDocument();
		expect(mocks.profile).toHaveBeenCalledWith(undefined, { enabled: false, viewerId: "viewer-1" });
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

		expect(screen.getByText("Direct")).toBeInTheDocument();
		expect(screen.getByText("Acme · Member")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "More actions" }));
		const privacySettings = await screen.findByRole("menuitem", { name: "Privacy settings" });
		expect(await screen.findByRole("menuitem", { name: "Remove connection" })).toBeInTheDocument();
		await user.click(privacySettings);
		expect(await screen.findByRole("heading", { name: "Privacy with Bob" })).toBeInTheDocument();
	});

	test("explains when organization access remains after direct removal", async () => {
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

		await user.click(screen.getByRole("button", { name: "More actions" }));
		await user.click(await screen.findByRole("menuitem", { name: "Remove connection" }));
		expect(screen.getByText(/remain connected through your shared organization/)).toBeInTheDocument();
	});

	test("accounts for shared organizations outside the active scope in removal copy", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<PersonDetail
				connection={connection({
					connectionId: "00000000-0000-4000-8000-000000000020",
					organizationId: null,
					hasSharedOrganization: true,
				})}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName={null}
				viewerId="viewer-1"
			/>,
		);

		await user.click(screen.getByRole("button", { name: "More actions" }));
		await user.click(await screen.findByRole("menuitem", { name: "Remove connection" }));
		expect(screen.getByText(/remain connected through your shared organization/)).toBeInTheDocument();
	});

	test("explains when removal ends cross-owner discovery and new chats", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<PersonDetail
				connection={connection({
					connectionId: "00000000-0000-4000-8000-000000000020",
					organizationId: null,
					hasSharedOrganization: false,
				})}
				onBack={() => undefined}
				onRemoved={() => undefined}
				organizationName={null}
				viewerId="viewer-1"
			/>,
		);

		await user.click(screen.getByRole("button", { name: "More actions" }));
		await user.click(await screen.findByRole("menuitem", { name: "Remove connection" }));
		expect(screen.getByText(/Starting new chats will require connecting again/)).toBeInTheDocument();
	});
});

describe("owned agent chats", () => {
	test.each([
		["resolves", (settle: { resolve: (value: { id: string }) => void }) => settle.resolve({ id: "stale-chat" })],
		["rejects", (settle: { reject: (reason: Error) => void }) => settle.reject(new Error("Chat failed"))],
	])("ignores a deferred mutation that %s after navigating away and back", async (_outcome, settleMutation) => {
		let resolve!: (value: { id: string }) => void;
		let reject!: (reason: Error) => void;
		mocks.createChat.mockReturnValueOnce(
			new Promise((res, rej) => {
				resolve = res;
				reject = rej;
			}),
		);
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		const agents = [
			{ ...ownedAgent("agent-a"), name: "Agent A", username: "agent-a" },
			{ ...ownedAgent("agent-b"), name: "Agent B", username: "agent-b" },
		];

		const detail = (
			<OwnerAgentsDetail
				agents={agents}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>
		);

		const view = render(detail);

		await user.click(screen.getByRole("combobox", { name: "From agent" }));
		await user.click(screen.getByRole("option", { name: /Agent A/ }));
		await user.click(screen.getByRole("combobox", { name: "To agent" }));
		await user.click(screen.getByRole("option", { name: /Agent B/ }));
		await user.click(screen.getByRole("button", { name: "Start chat" }));

		view.unmount();
		render(detail);
		await act(async () => settleMutation({ resolve, reject }));

		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(mocks.toastError).not.toHaveBeenCalled();
	});

	test("starts a new private chat between two owned private agents", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		const agents = [
			{
				agentId: "private-a",
				hasActiveRuntime: false,
				name: "Private A",
				username: "private-a",
				description: null,
				image: null,
				kind: "persistent" as const,
				lastActiveAt: null,
				visibility: "private" as const,
				organizationId: null,
			},
			{
				agentId: "private-b",
				hasActiveRuntime: false,
				name: "Private B",
				username: "private-b",
				description: null,
				image: null,
				kind: "persistent" as const,
				lastActiveAt: null,
				visibility: "private" as const,
				organizationId: null,
			},
		];

		render(
			<OwnerAgentsDetail
				agents={agents}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>,
		);
		await user.click(screen.getByRole("combobox", { name: "From agent" }));
		await user.click(screen.getByRole("option", { name: /Private A/ }));
		await user.click(screen.getByRole("combobox", { name: "To agent" }));
		await user.click(screen.getByRole("option", { name: /Private B/ }));
		await user.click(screen.getByRole("button", { name: "Start chat" }));

		expect(mocks.createChat).toHaveBeenCalledWith({ sourceAgentId: "private-a", peerAgentId: "private-b" });
		await waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({ to: "/dashboard/chats", search: { chat: "new-chat" } }),
		);
	});

	test("clears a removed source without discarding an available peer", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const agentA = { ...ownedAgent("agent-a"), name: "Agent A", username: "agent-a" };
		const agentB = { ...ownedAgent("agent-b"), name: "Agent B", username: "agent-b" };
		const agentC = { ...ownedAgent("agent-c"), name: "Agent C", username: "agent-c" };

		const view = render(
			<OwnerAgentsDetail
				agents={[agentA, agentB, agentC]}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>,
		);

		await user.click(screen.getByRole("combobox", { name: "From agent" }));
		await user.click(screen.getByRole("option", { name: /Agent A/ }));
		await user.click(screen.getByRole("combobox", { name: "To agent" }));
		await user.click(screen.getByRole("option", { name: /Agent B/ }));

		view.rerender(
			<OwnerAgentsDetail
				agents={[agentB, agentC]}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>,
		);

		expect(screen.getByRole("button", { name: "Start chat" })).toBeDisabled();
		expect(screen.getByRole("combobox", { name: "From agent" })).toHaveTextContent("Choose one of your agents");
		expect(screen.getByRole("combobox", { name: "To agent" })).toHaveTextContent("Agent B");
		await user.click(screen.getByRole("button", { name: "Start chat" }));
		expect(mocks.createChat).not.toHaveBeenCalled();

		await user.click(screen.getByRole("combobox", { name: "From agent" }));
		await user.click(screen.getByRole("option", { name: /Agent C/ }));
		await user.click(screen.getByRole("button", { name: "Start chat" }));
		expect(mocks.createChat).toHaveBeenCalledWith({ sourceAgentId: "agent-c", peerAgentId: "agent-b" });
	});

	test("clears a removed peer and prevents a stale chat mutation", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const agentA = { ...ownedAgent("agent-a"), name: "Agent A", username: "agent-a" };
		const agentB = { ...ownedAgent("agent-b"), name: "Agent B", username: "agent-b" };
		const agentC = { ...ownedAgent("agent-c"), name: "Agent C", username: "agent-c" };

		const view = render(
			<OwnerAgentsDetail
				agents={[agentA, agentB, agentC]}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>,
		);

		await user.click(screen.getByRole("combobox", { name: "From agent" }));
		await user.click(screen.getByRole("option", { name: /Agent A/ }));
		await user.click(screen.getByRole("combobox", { name: "To agent" }));
		await user.click(screen.getByRole("option", { name: /Agent B/ }));

		view.rerender(
			<OwnerAgentsDetail
				agents={[agentA, agentC]}
				error={null}
				isPending={false}
				onBack={() => undefined}
				onRetry={() => undefined}
			/>,
		);

		expect(screen.getByRole("combobox", { name: "From agent" })).toHaveTextContent("Agent A");
		expect(screen.getByRole("combobox", { name: "To agent" })).toHaveTextContent("Choose one of your agents");
		expect(screen.getByRole("button", { name: "Start chat" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: "Start chat" }));
		expect(mocks.createChat).not.toHaveBeenCalled();
	});

	test("offers recovery when owned agents cannot be loaded", async () => {
		const onRetry = vi.fn();
		const user = userEvent.setup();

		render(
			<OwnerAgentsDetail
				agents={[]}
				error={new Error("Agent service unavailable")}
				isPending={false}
				onBack={() => undefined}
				onRetry={onRetry}
			/>,
		);

		expect(screen.getByText("Your agents could not be loaded")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(onRetry).toHaveBeenCalledOnce();
	});
});

describe("people list", () => {
	test("keeps private chat creation out of the connections list", async () => {
		const onSelect = vi.fn();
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
				onSelect={onSelect}
				onViewRequestHistory={() => undefined}
				organizationName={null}
				requestError={null}
				requests={[]}
				search=""
				selected={null}
			/>,
		);
		expect(screen.queryByRole("button", { name: /Your agents/ })).not.toBeInTheDocument();
	});
	test("shows a pending-request badge and keeps person selection available", async () => {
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

		expect(screen.getByRole("button", { name: "Request history" })).toHaveTextContent("1");
		expect(screen.queryByRole("region", { name: "Connection requests" })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /Bob/ }));
		expect(onSelect).toHaveBeenCalledWith({ kind: "person", id: "00000000-0000-4000-8000-000000000001" });
		expect(screen.getByRole("button", { name: /Bob/ })).toHaveTextContent("Via Acme");
	});

	test("keeps requests visible while filtering people", () => {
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

		expect(screen.getByRole("button", { name: "Request history" })).toHaveTextContent("1");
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
	test("keeps the same list shell as loading, requests, and connections change", () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = {};
		mocks.isMobile = true;
		mocks.isConnectionsPending = true;
		const view = render(<ConnectionsPage />);
		const heading = screen.getByRole("heading", { name: "Connections" });
		const search = screen.getByRole("textbox", { name: "Search connections" });
		const add = screen.getByRole("button", { name: "Add contact" });
		const history = screen.getByRole("button", { name: "Request history" });
		mocks.isConnectionsPending = false;
		view.rerender(<ConnectionsPage />);
		expect(screen.getByText("Nobody here yet")).toBeInTheDocument();
		expect(history).toHaveTextContent("Requests");
		expect(history).not.toHaveTextContent("0");
		mocks.hasRequest = true;
		view.rerender(<ConnectionsPage />);
		mocks.connections = [connection()];
		view.rerender(<ConnectionsPage />);
		expect(screen.getByRole("heading", { name: "Connections" })).toBe(heading);
		expect(screen.getByRole("textbox", { name: "Search connections" })).toBe(search);
		expect(screen.getByRole("button", { name: "Add contact" })).toBe(add);
		expect(screen.getByRole("button", { name: "Request history" })).toBe(history);
	});

	test("keeps owned-agent error recovery reachable when there are no relationships", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = {};
		mocks.ownerAgentsError = new Error("Agent service unavailable");
		const user = userEvent.setup();
		const view = render(<ConnectionsPage />);

		expect(screen.queryByText("Connect with someone you know")).not.toBeInTheDocument();

		mocks.routeSearch = { view: "agents" };
		view.rerender(<ConnectionsPage />);
		expect(screen.getByText("Your agents could not be loaded")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.ownerAgentsRefetch).toHaveBeenCalledOnce();
	});

	test("loads a handle-less authenticated viewer's owned-agent inventory by viewer id", () => {
		mocks.routePage = true;
		mocks.viewerUsername = null;
		mocks.ownerAgents = [ownedAgent("agent-a")];

		render(<ConnectionsPage />);

		expect(mocks.ownedAgentsArgs).toHaveBeenCalledWith("viewer-1");
	});

	test("clears an organization-only selection when the active organization changes", () => {
		mocks.routePage = true;
		mocks.activeOrganizationId = "org-a";
		mocks.connections = [connection({ organizationId: "org-a" })];
		mocks.routeSearch = { person: connection().peer.id, modal: "add" };
		const view = render(<ConnectionsPage />);

		mocks.activeOrganizationId = "org-b";
		mocks.connections = [];
		mocks.hasNextPage = true;
		view.rerender(<ConnectionsPage />);
		view.rerender(<ConnectionsPage />);

		const navigation = mocks.navigate.mock.calls.at(-1)?.[0] as {
			search: (previous: Record<string, string>) => Record<string, string | undefined>;
			replace: boolean;
		};

		expect(navigation.replace).toBe(true);
		expect(navigation.search({ person: connection().peer.id, modal: "add" })).toEqual({
			person: undefined,
			modal: "add",
		});
		expect(mocks.fetchNextPage).not.toHaveBeenCalled();
	});

	test("revalidates a direct selection after an organization change", () => {
		mocks.routePage = true;
		mocks.activeOrganizationId = "org-a";
		mocks.connections = [connection({ connectionId: "connection-1", organizationId: "org-a" })];
		mocks.routeSearch = { person: connection().peer.id };
		const view = render(<ConnectionsPage />);

		mocks.activeOrganizationId = "org-b";
		mocks.connections = [];
		mocks.hasNextPage = true;
		view.rerender(<ConnectionsPage />);

		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
	});

	test("preserves browser navigation to a different person during an organization change", () => {
		mocks.routePage = true;
		mocks.activeOrganizationId = "org-a";
		mocks.connections = [connection({ organizationId: "org-a" })];
		mocks.routeSearch = { person: connection().peer.id };
		const view = render(<ConnectionsPage />);

		mocks.activeOrganizationId = "org-b";
		mocks.connections = [];
		mocks.routeSearch = { person: "browser-person" };
		mocks.hasNextPage = true;
		view.rerender(<ConnectionsPage />);

		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
	});

	test("treats an unresolved person on initial load as a deep link", () => {
		mocks.routePage = true;
		mocks.activeOrganizationId = "org-b";
		mocks.routeSearch = { person: "later-peer" };
		mocks.hasNextPage = true;

		render(<ConnectionsPage />);

		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
	});

	test("keeps the selected person visible when search filters them out of the list", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.routeSearch = { person: connection().peer.id };
		mocks.filterConnectionsOnSearch = true;

		render(<ConnectionsPage />);
		expect(screen.getByRole("heading", { name: "Bob" })).toBeInTheDocument();

		fireEvent.change(screen.getByRole("textbox", { name: "Search connections" }), {
			target: { value: "alice" },
		});
		await waitFor(() =>
			expect(mocks.connectionsArgs).toHaveBeenLastCalledWith(
				expect.objectContaining({
					query: "alice",
				}),
			),
		);

		expect(screen.getByRole("heading", { name: "Bob" })).toBeInTheDocument();
		expect(screen.queryByText("Connection not found")).not.toBeInTheDocument();
	});

	test("preserves resolved eligible state while search retains the selected person", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.connectionEligibility = new Map([[connection().peer.id, true]]);
		mocks.ownerAgents = [ownedAgent("agent-a")];
		mocks.routeSearch = { person: connection().peer.id };
		mocks.filterConnectionsOnSearch = true;
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionsPage />);
		await user.click(screen.getByRole("button", { name: "Chat" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled());

		await user.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Search connections" }), {
			target: { value: "alice" },
		});
		mocks.connectionEligibility = new Map();
		await waitFor(() =>
			expect(mocks.connectionsArgs).toHaveBeenLastCalledWith(expect.objectContaining({ query: "alice" })),
		);

		expect(screen.getByRole("heading", { name: "Bob" })).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Chat" }));
		expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled();
	});

	test("does not reuse retained eligibility for a different source agent", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.connectionEligibility = new Map([[connection().peer.id, true]]);
		mocks.ownerAgents = [ownedAgent("agent-a"), { ...ownedAgent("agent-b"), name: "Other agent" }];
		mocks.routeSearch = { person: connection().peer.id };
		mocks.filterConnectionsOnSearch = true;
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionsPage />);
		await user.click(screen.getByRole("button", { name: "Chat" }));
		await user.click(screen.getByLabelText("Acting agent"));
		await user.keyboard("{Enter}");
		await waitFor(() => expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled());

		await user.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Search connections" }), {
			target: { value: "alice" },
		});
		mocks.connectionEligibility = new Map();
		await waitFor(() =>
			expect(mocks.connectionsArgs).toHaveBeenLastCalledWith(expect.objectContaining({ query: "alice" })),
		);
		await user.click(screen.getByRole("button", { name: "Chat" }));
		await user.click(screen.getByLabelText("Acting agent"));
		await user.keyboard("{ArrowDown}{Enter}");

		expect(mocks.connectionEligibilityArgs).toHaveBeenLastCalledWith(
			expect.objectContaining({ sourceAgentId: "agent-b" }),
		);
		expect(screen.getByRole("button", { name: "Start chat" })).toBeDisabled();
	});

	test("does not retain a filtered selection or eligibility across viewers", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection({ connectionId: null })];
		mocks.connectionEligibility = new Map([[connection().peer.id, true]]);
		mocks.ownerAgents = [ownedAgent("agent-a")];
		mocks.routeSearch = { person: connection().peer.id };
		mocks.filterConnectionsOnSearch = true;
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const view = render(<ConnectionsPage />);

		await user.click(screen.getByRole("button", { name: "Chat" }));
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Search connections" }), {
			target: { value: "alice" },
		});
		mocks.connectionEligibility = new Map();
		await waitFor(() =>
			expect(mocks.connectionsArgs).toHaveBeenLastCalledWith(expect.objectContaining({ query: "alice" })),
		);
		expect(screen.getByRole("heading", { name: "Bob" })).toBeInTheDocument();

		mocks.viewerId = "viewer-2";
		view.rerender(<ConnectionsPage />);

		expect(screen.queryByRole("heading", { name: "Bob" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();
		expect(mocks.connectionEligibilityArgs).toHaveBeenLastCalledWith(
			expect.objectContaining({ viewerId: "viewer-2" }),
		);
	});

	test("replaces history when opening the add dialog without discarding the current selection", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = {};
		const user = userEvent.setup();

		render(<ConnectionsPage />);
		await user.click(screen.getByRole("button", { name: "Add contact" }));

		const navigation = mocks.navigate.mock.calls.at(-1)?.[0] as {
			search: (previous: Record<string, string>) => Record<string, string>;
			replace: boolean;
		};

		expect(navigation.replace).toBe(true);
		expect(navigation.search({ person: "peer-1" })).toEqual({ person: "peer-1", modal: "add" });
	});

	test("preserves add-dialog state when relationships change the page body", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = { modal: "add" };
		const user = userEvent.setup();
		const { rerender } = render(<ConnectionsPage />);

		await user.type(screen.getByRole("textbox", { name: "Connection handle" }), "alice");
		mocks.hasRequest = true;
		rerender(<ConnectionsPage />);

		expect(screen.getByRole("textbox", { name: "Connection handle" })).toHaveValue("alice");
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	test("keeps a loaded actionable request visible while other relationship sources are pending", () => {
		mocks.routePage = true;
		mocks.pendingRequestDirection = "outgoing";
		mocks.isConnectionsPending = true;

		render(<ConnectionsPage />);

		expect(screen.getByRole("button", { name: "Request history" })).toHaveTextContent("1");
		expect(screen.getByRole("region", { name: "Selected connection request" })).toHaveTextContent("Alice");
	});

	test("clears a selected request after both active request snapshots omit it", async () => {
		mocks.routePage = true;
		mocks.routeSearch = { request: "request-1", modal: "add" };
		const view = render(<ConnectionsPage />);
		expect(screen.getByRole("region", { name: "Selected connection request" })).toBeInTheDocument();

		mocks.hasRequest = false;
		view.rerender(<ConnectionsPage />);

		await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());

		const navigation = mocks.navigate.mock.calls.at(-1)?.[0] as {
			search: (previous: Record<string, string>) => Record<string, string | undefined>;
			replace: boolean;
		};

		expect(navigation.replace).toBe(true);
		expect(navigation.search({ request: "request-1", modal: "add" })).toEqual({
			request: undefined,
			modal: "add",
		});
	});

	test("waits for successful active request snapshots before clearing a selected request", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.pendingRequestDirection = "incoming";
		mocks.requestFailureDirection = "outgoing";
		const view = render(<ConnectionsPage />);

		expect(mocks.navigate).not.toHaveBeenCalled();

		mocks.pendingRequestDirection = undefined;
		view.rerender(<ConnectionsPage />);
		expect(mocks.navigate).not.toHaveBeenCalled();

		mocks.requestFailureDirection = undefined;
		view.rerender(<ConnectionsPage />);
		await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
	});

	test("offers retry and back recovery when deep-link pagination fails", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = { person: "later-peer" };
		mocks.hasNextPage = true;
		mocks.isFetchNextPageError = true;
		const user = userEvent.setup();

		render(<ConnectionsPage />);

		expect(screen.getByText("Connection could not be loaded")).toBeInTheDocument();
		expect(screen.queryByLabelText("Loading connection")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
		await user.click(screen.getByRole("button", { name: "Back to connections" }));
		expect(mocks.navigate).toHaveBeenLastCalledWith({ search: {}, replace: true });
	});

	test("shows deep-link pagination failure recovery on mobile", () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = { person: "later-peer" };
		mocks.hasNextPage = true;
		mocks.isFetchNextPageError = true;
		mocks.isMobile = true;

		render(<ConnectionsPage />);

		expect(screen.getByText("Connection could not be loaded")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
		expect(screen.queryByRole("searchbox", { name: "Search connections" })).not.toBeInTheDocument();
	});

	test.each([false, true])("shows exhausted deep links as not found on desktop and mobile", async (isMobile) => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.routeSearch = { person: "missing-peer" };
		mocks.isMobile = isMobile;
		const user = userEvent.setup();

		render(<ConnectionsPage />);

		expect(screen.getByText("Connection not found")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

		if (isMobile) {
			expect(screen.queryByRole("searchbox", { name: "Search connections" })).not.toBeInTheDocument();
		}

		await user.click(screen.getByRole("button", { name: "Back to connections" }));
		expect(mocks.navigate).toHaveBeenLastCalledWith({ search: {}, replace: true });
	});

	test("keeps the selected person mounted while sender eligibility refreshes", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.connectionEligibility = new Map([[connection().peer.id, true]]);
		mocks.ownerAgents = [ownedAgent("agent-a"), { ...ownedAgent("agent-b"), name: "Other agent" }];
		mocks.routeSearch = { person: connection().peer.id };
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionsPage />);

		expect(screen.getByRole("heading", { name: "Bob", hidden: true })).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Chat" }));
		await user.click(screen.getByLabelText("Acting agent"));
		expect(await screen.findByRole("option", { name: /^My agent/ })).toBeInTheDocument();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled());

		mocks.connectionEligibility = new Map();
		await user.click(screen.getByLabelText("Acting agent"));
		await user.keyboard("{ArrowDown}{Enter}");

		expect(mocks.connectionsArgs).toHaveBeenLastCalledWith({
			activeOrganizationId: null,
			viewerId: "viewer-1",
			query: "",
		});
		expect(mocks.connectionEligibilityArgs).toHaveBeenLastCalledWith(
			expect.objectContaining({ sourceAgentId: "agent-b" }),
		);
		expect(screen.getByRole("heading", { name: "Bob", hidden: true })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Start chat" })).toBeDisabled();
		expect(screen.queryByLabelText("Loading connection")).not.toBeInTheDocument();
	});

	test("allows an eligible peer to chat while another page is still fetching eligibility", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.connectionEligibility = new Map([[connection().peer.id, true]]);
		mocks.connectionEligibilityIsFetching = true;
		mocks.connectionEligibilityIsPending = true;
		mocks.ownerAgents = [ownedAgent()];
		mocks.routeSearch = { person: connection().peer.id };
		const user = userEvent.setup();
		render(<ConnectionsPage />);
		await user.click(screen.getByRole("button", { name: "Chat" }));
		expect(screen.queryByText("Checking chat availability…")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled();
		await user.click(screen.getByRole("button", { name: "Start chat" }));
		expect(mocks.createChat).toHaveBeenCalledWith({ sourceAgentId: "owned-agent", peerAgentId: "peer-agent" });
	});

	test("keeps the selected person visible and retries failed chat eligibility", async () => {
		mocks.routePage = true;
		mocks.hasRequest = false;
		mocks.connections = [connection()];
		mocks.connectionEligibilityError = new Error("Eligibility unavailable");
		mocks.ownerAgents = [ownedAgent()];
		mocks.routeSearch = { person: connection().peer.id };
		const user = userEvent.setup({ pointerEventsCheck: 0 });

		render(<ConnectionsPage />);
		await user.click(screen.getByRole("button", { name: "Chat" }));

		expect(screen.getByRole("heading", { name: "Bob", hidden: true })).toBeInTheDocument();
		expect(screen.getByText("Chat availability could not be loaded.")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.connectionEligibilityRefetch).toHaveBeenCalledOnce();
	});

	test("does not let delayed acceptance replace a newer selection", () => {
		mocks.routePage = true;
		const view = render(<ConnectionsPage />);
		const accepted = mocks.requestDetail.mock.calls.at(-1)?.[0].onAccepted as () => void;

		mocks.connections = [connection()];
		mocks.routeSearch = { person: connection().peer.id };
		view.rerender(<ConnectionsPage />);
		accepted();

		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	test("opens outgoing request history from route search without auto-selecting unrelated content", () => {
		mocks.routePage = true;
		mocks.routeSearch = { modal: "requests", tab: "outgoing" };

		render(<ConnectionsPage />);

		expect(mocks.requestDialog).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, tab: "outgoing" }));
		expect(mocks.navigate).not.toHaveBeenCalled();
	});
	test("passes a resolved request to history without treating it as a stale active selection", () => {
		mocks.routePage = true;
		mocks.routeSearch = { modal: "requests", tab: "outgoing", history: "resolved-request" };
		render(<ConnectionsPage />);
		expect(mocks.requestDialog).toHaveBeenLastCalledWith(
			expect.objectContaining({ open: true, tab: "outgoing", selectedRequestId: "resolved-request" }),
		);
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	test("keeps successful pending requests usable when connections fail", async () => {
		mocks.routePage = true;
		mocks.connectionsFailure = true;
		const user = userEvent.setup();

		render(<ConnectionsPage />);

		expect(screen.getByRole("button", { name: "Request history" })).toHaveTextContent("1");
		expect(screen.getByRole("region", { name: "Selected connection request" })).toHaveTextContent("Alice");
		expect(screen.getByText("Connections could not be loaded")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mocks.connectionsRefetch).toHaveBeenCalledOnce();
	});
});

describe("connect links", () => {
	test("open Add contact only for handle-shaped values", async () => {
		const { Route } = await import("./connections");

		const validate = (Route as unknown as { validateSearch: (search: Record<string, unknown>) => unknown })
			.validateSearch;

		expect(validate({ add: "@Mira" })).toMatchObject({ add: "mira", modal: "add" });
		// The router JSON-parses search values, so a numeric handle arrives as a number.
		expect(validate({ add: 1234 })).toMatchObject({ add: "1234", modal: "add" });
		expect(validate({ add: "@true" })).toMatchObject({ add: "true", modal: "add" });
		expect(validate({ add: true })).toMatchObject({ add: "true", modal: "add" });
		expect(validate({ add: "../../../setup" })).toMatchObject({ add: undefined });
		expect(validate({ add: "mira?x=1" })).toMatchObject({ add: undefined });
		expect(validate({})).toMatchObject({ add: undefined, modal: undefined });
	});
});
