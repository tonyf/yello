import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon, UsersRoundIcon } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { AddConnectionDialog } from "@/components/connections/add-connection-dialog";
import type { ConnectionPolicyAction } from "@/components/connections/connection-policy-dialog";
import {
	ConnectionRequestsDialog,
	type ConnectionRequestsTab,
} from "@/components/connections/connection-requests-dialog";
import { OwnerAgentsDetail } from "@/components/connections/owner-agents-detail";
import { type ConnectionsSelection, PeopleList, requestPeer } from "@/components/connections/people-list";
import { PersonDetail } from "@/components/connections/person-detail";
import { RequestDetail } from "@/components/connections/request-detail";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useIsMobile } from "@/hooks/use-mobile";
import type { Connection, ConnectionRequest } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { shouldFetchNextConnectionPage } from "@/lib/connection-deep-link";
import { useConnectionEligibility, useConnections } from "@/lib/discovery-queries";
import { useConnectionRequests, useOrganizations, useOwnedAgents } from "@/lib/queries";

type ConnectionsSearch = {
	modal?: "add" | "requests";
	add?: string;
	person?: string;
	request?: string;
	history?: string;
	tab?: ConnectionRequestsTab;
	view?: "agents";
};

type PolicyDialogState = {
	requestId: string;
	action: ConnectionPolicyAction;
	layout: "mobile" | "desktop";
} | null;

function policyDialogState(
	requestId: string,
	action: ConnectionPolicyAction | null,
	isMobile: boolean,
): PolicyDialogState {
	return action ? { requestId, action, layout: isMobile ? "mobile" : "desktop" } : null;
}

function policyActionForRequest(dialog: PolicyDialogState, requestId: string) {
	return dialog?.requestId === requestId ? dialog.action : null;
}

/*
 * A shared connect link (?add=handle) opens Add contact with that handle filled in.
 * The router JSON-parses search values, so copied links prefix the handle with @ to keep
 * handles like 1234 or true as text. A bare value typed by hand may still arrive parsed.
 * Anything that is not handle-shaped is dropped before it can reach the lookup path.
 */
const ConnectLinkHandle = z
	.union([z.string(), z.number(), z.boolean()])
	.transform((value) => String(value).trim().replace(/^@/, "").toLowerCase())
	.pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/));

export const Route = createFileRoute("/dashboard/connections")({
	validateSearch: (search): ConnectionsSearch => ({
		add: ConnectLinkHandle.optional().catch(undefined).parse(search.add),
		modal:
			search.add !== undefined || search.modal === "add"
				? "add"
				: search.modal === "requests"
					? "requests"
					: undefined,
		person: z.string().optional().catch(undefined).parse(search.person),
		request: z.string().optional().catch(undefined).parse(search.request),
		history: z.string().optional().catch(undefined).parse(search.history),
		tab: search.tab === "outgoing" ? "outgoing" : search.tab === "incoming" ? "incoming" : undefined,
		view: search.view === "agents" ? "agents" : undefined,
	}),
	component: ConnectionsPage,
});

function useConnectionsController() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const activeOrganizationId = session?.session.activeOrganizationId ?? null;

	const {
		modal,
		add: addHandle,
		person: requestedPersonId,
		request: requestedRequestId,
		history: historyRequestId,
		tab: requestHistoryTab,
		view,
	} = Route.useSearch();

	const navigate = Route.useNavigate();
	const isMobile = useIsMobile();
	const [search, setSearch] = useState("");
	const [policyDialog, setPolicyDialog] = useState<PolicyDialogState>(null);
	const [selectedSourceAgentId, setSelectedSourceAgentId] = useState<string | null>(null);

	const viewportReady = useIsHydrated();
	const normalizedSearch = search.trim().toLowerCase();
	const query = useDebouncedValue(normalizedSearch);

	const {
		connectionsQuery,
		connections,
		incomingQuery,
		outgoingQuery,
		requests,
		organizationName,
		ownerAgentsQuery,
		ownerAgents,
	} = useConnectionLists(viewerId, activeOrganizationId, query);

	const sourceAgentId = ownerAgents.some((agent) => agent.agentId === selectedSourceAgentId)
		? selectedSourceAgentId
		: null;

	const connectionEligibility = useConnectionEligibility({
		viewerId,
		pages: connectionsQuery.data?.pages ?? [],
		sourceAgentId,
	});

	const isSearching =
		normalizedSearch !== query || (connectionsQuery.isFetching && !connectionsQuery.isFetchingNextPage);

	const queriedSelectedConnection = connections.find((connection) => connection.peer.id === requestedPersonId) ?? null;

	const resolvedSelectedConnection = useRetainedPerson({
		queriedSelectedConnection,
		viewerId,
		activeOrganizationId,
		normalizedSearch,
		requestedPersonId,
	});

	const retainedEligibility = useRetainedEligibility({
		viewerId,
		activeOrganizationId,
		sourceAgentId,
		resolvedSelectedConnection,
		queriedSelectedConnection,
		normalizedSearch,
		eligibility: connectionEligibility.data,
	});

	const { selectedConnection, selectedEligibilityError, isSelectedEligibilityPending } = selectedChatEligibility({
		resolvedSelectedConnection,
		sourceAgentId,
		retainedEligibility,
		connectionEligibility,
	});

	const selectedRequest = requests.find((request) => request.id === requestedRequestId) ?? null;

	const selected = resolvedSelection(resolvedSelectedConnection, selectedRequest, view);
	const routeSelectionKey = requestedSelectionKey(requestedRequestId, requestedPersonId, view);

	const [lastRouteSelectionKey, setLastRouteSelectionKey] = useState(routeSelectionKey);
	const intendedSelectionKeyRef = useRef(routeSelectionKey);

	if (lastRouteSelectionKey !== routeSelectionKey) {
		setLastRouteSelectionKey(routeSelectionKey);
		setPolicyDialog(null);
	}

	useLayoutEffect(() => {
		intendedSelectionKeyRef.current = routeSelectionKey;
	}, [routeSelectionKey]);

	const shouldResetScopedPerson = useScopedPersonReset({
		viewerId,
		activeOrganizationId,
		queriedSelectedConnection,
		requestedPersonId,
	});

	useEffect(() => {
		if (!shouldResetScopedPerson) return;
		intendedSelectionKeyRef.current = null;
		void navigate({
			search: (previous) => ({ ...previous, person: undefined }),
			replace: true,
		});
	}, [navigate, shouldResetScopedPerson]);

	const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = connectionsQuery;
	useEffect(() => {
		if (
			shouldResetScopedPerson ||
			!shouldFetchNextConnectionPage({
				requestedPersonId,
				hasSelectedConnection: !!queriedSelectedConnection,
				search: normalizedSearch,
				hasNextPage: hasNextPage,
				isFetchingNextPage: isFetchingNextPage,
				isFetchNextPageError: isFetchNextPageError,
			})
		)
			return;
		void fetchNextPage();
	}, [
		fetchNextPage,
		hasNextPage,
		isFetchNextPageError,
		isFetchingNextPage,
		normalizedSearch,
		requestedPersonId,
		queriedSelectedConnection,
		shouldResetScopedPerson,
	]);

	const select = (selection: ConnectionsSelection | null, replace = false) => {
		intendedSelectionKeyRef.current = selection
			? selection.kind === "agents"
				? "agents"
				: `${selection.kind}:${selection.id}`
			: null;
		setPolicyDialog(null);

		return navigate({
			search: selectionSearch(selection),
			replace,
		});
	};

	// Active requests have no detail lookup or pagination fallback. Once both snapshots
	// conclusively omit the selected request, remove only that stale route field so desktop
	// auto-selection can resume and unrelated modal state survives. Both guards protect a
	// browser or user selection that changes after this render.
	useEffect(() => {
		if (
			!requestedRequestId ||
			selectedRequest ||
			incomingQuery.isPending ||
			incomingQuery.isFetching ||
			incomingQuery.error ||
			outgoingQuery.isPending ||
			outgoingQuery.isFetching ||
			outgoingQuery.error
		) {
			return;
		}

		const staleSelectionKey = `request:${requestedRequestId}`;

		if (intendedSelectionKeyRef.current !== staleSelectionKey) return;
		intendedSelectionKeyRef.current = null;
		void navigate({
			search: (previous) =>
				previous.request === requestedRequestId ? { ...previous, request: undefined } : previous,
			replace: true,
		});
	}, [
		incomingQuery.error,
		incomingQuery.isFetching,
		incomingQuery.isPending,
		navigate,
		outgoingQuery.error,
		outgoingQuery.isFetching,
		outgoingQuery.isPending,
		requestedRequestId,
		selectedRequest,
	]);

	// Land on something useful on desktop: the first incoming request if one is waiting,
	// otherwise the first person. On mobile the list is the landing view.
	const requestsPending = incomingQuery.isPending || outgoingQuery.isPending;
	useInitialConnectionSelection({
		viewportReady,
		connectionsQuery,
		requestsPending,
		ownerAgentsQuery,
		isMobile,
		requestedPersonId,
		requestedRequestId,
		modal,
		view,
		requests,
		connections,
		intendedSelectionKeyRef,
		navigate,
	});

	const { openAdd, closeAdd, openRequestHistory, closeRequestHistory } = connectionDialogActions(navigate);

	return {
		modal,
		addHandle,
		historyRequestId,
		openAdd,
		closeAdd,
		requestHistoryTab,
		openRequestHistory,
		closeRequestHistory,
		connectionsQuery,
		incomingQuery,
		outgoingQuery,
		connections,
		isSearching,
		requestsPending,
		setSearch,
		select,
		organizationName,
		requests,
		search,
		selected,
		requestedPersonId,
		resolvedSelectedConnection,
		ownerAgents,
		ownerAgentsQuery,
		selectedConnection,
		selectedEligibilityError,
		connectionEligibility,
		isSelectedEligibilityPending,
		setSelectedSourceAgentId,
		sourceAgentId,
		viewerId,
		selectedRequest,
		intendedSelectionKeyRef,
		policyDialog,
		setPolicyDialog,
		isMobile,
	};
}

function ConnectionsPage() {
	const controller = useConnectionsController();

	if (!controller.viewerId) return null;

	return <ConnectionsView controller={{ ...controller, viewerId: controller.viewerId }} />;
}

type ConnectionsController = ReturnType<typeof useConnectionsController> & { viewerId: string };

function ConnectionsView({ controller }: { controller: ConnectionsController }) {
	const {
		modal,
		addHandle,
		historyRequestId,
		openAdd,
		closeAdd,
		requestHistoryTab,
		openRequestHistory,
		closeRequestHistory,
		connectionsQuery,
		incomingQuery,
		outgoingQuery,
		connections,
		isSearching,
		requestsPending,
		setSearch,
		select,
		organizationName,
		requests,
		search,
		selected,
		requestedPersonId,
		resolvedSelectedConnection,
		policyDialog,
		isMobile,
	} = controller;

	const addDialog = (
		<AddConnectionDialog
			key={addHandle}
			initialHandle={addHandle}
			onOpenChange={(open) => (open ? openAdd() : closeAdd())}
			open={modal === "add"}
		/>
	);

	const dialogs = (
		<>
			{addDialog}
			<ConnectionRequestsDialog
				key={historyRequestId ?? "request-history"}
				selectedRequestId={historyRequestId}
				onOpenChange={(open) => (open ? openRequestHistory(requestHistoryTab) : closeRequestHistory())}
				onTabChange={openRequestHistory}
				open={modal === "requests"}
				tab={requestHistoryTab ?? "incoming"}
			/>
		</>
	);

	const renderPage = (body: ReactNode) => (
		<>
			{body}
			{dialogs}
		</>
	);

	const connectionError = connectionsQuery.error;
	const requestError = incomingQuery.error ?? outgoingQuery.error;

	const list = (
		<PeopleList
			connectionError={connectionError}
			connections={connections}
			hasNextPage={!isSearching && connectionsQuery.hasNextPage}
			isFetchingNextPage={connectionsQuery.isFetchingNextPage}
			isPending={connectionsQuery.isPending}
			isSearching={isSearching}
			isRequestsPending={requestsPending}
			onAddContact={openAdd}
			onLoadMore={() => void connectionsQuery.fetchNextPage()}
			onRetryConnections={() => void connectionsQuery.refetch()}
			onRetryRequests={() => void Promise.all([incomingQuery.refetch(), outgoingQuery.refetch()])}
			onSearchChange={setSearch}
			onSelect={select}
			onViewRequestHistory={openRequestHistory}
			organizationName={organizationName}
			requestError={requestError}
			requests={requests}
			search={search}
			selected={selected}
		/>
	);

	const personStatus = requestedPersonStatus(connectionsQuery, requestedPersonId, resolvedSelectedConnection);
	const resolvingRequestedPerson = personStatus === "loading";
	const requestedPersonLoadFailed = personStatus === "error";
	const requestedPersonNotFound = personStatus === "missing";

	const detail = (
		<ConnectionsDetail
			controller={controller}
			requestedPersonLoadFailed={requestedPersonLoadFailed}
			resolvingRequestedPerson={resolvingRequestedPerson}
			requestedPersonNotFound={requestedPersonNotFound}
		/>
	);

	const mobileLayout = policyDialog ? policyDialog.layout === "mobile" : isMobile;

	const showMobileDetail =
		!!selected || resolvingRequestedPerson || requestedPersonLoadFailed || requestedPersonNotFound;

	return renderPage(
		<div className="flex h-[calc(100svh-3rem)] flex-col md:h-svh">
			{/* h-svh, not flex-1: the sidebar shell only sets min-h-svh, so a percentage height chain
			    has no definite ancestor and the page would grow to content height instead of scrolling. */}
			<div className="min-h-0 flex-1">
				{mobileLayout ? (
					<div className="h-full min-h-0">{showMobileDetail ? detail : list}</div>
				) : (
					<ResizablePanelGroup orientation="horizontal">
						{/* Each pane scrolls internally, so the pane itself must never become a scroll box. */}
						<ResizablePanel defaultSize="30%" maxSize="42%" minSize="16rem" className="overflow-hidden">
							{list}
						</ResizablePanel>
						<ResizableHandle />
						<ResizablePanel className="overflow-hidden">{detail}</ResizablePanel>
					</ResizablePanelGroup>
				)}
			</div>
		</div>,
	);
}

type PersonSelectionScope = {
	viewerId: string | null;
	activeOrganizationId: string | null;
	queriedSelectedConnection: Connection | null;
	requestedPersonId: string | undefined;
};

type RetainedPersonOptions = PersonSelectionScope & { normalizedSearch: string };

function useRetainedPerson(options: RetainedPersonOptions) {
	const { queriedSelectedConnection, normalizedSearch, requestedPersonId } = options;
	const [retained, setRetained] = useState<PersonSelectionScope | null>(null);

	if (
		queriedSelectedConnection &&
		(!samePersonScope(retained, options) || retained?.queriedSelectedConnection !== queriedSelectedConnection)
	) {
		setRetained(options);
	}

	if (queriedSelectedConnection) return queriedSelectedConnection;

	if (!normalizedSearch || !samePersonScope(retained, options)) return null;
	const connection = retained?.queriedSelectedConnection;

	return connection && connection.peer.id === requestedPersonId ? connection : null;
}

function samePersonScope(a: PersonSelectionScope | null, b: PersonSelectionScope) {
	return a?.viewerId === b.viewerId && a?.activeOrganizationId === b.activeOrganizationId;
}

function useScopedPersonReset(options: PersonSelectionScope) {
	const [previous, setPrevious] = useState(options);
	const sameScope = samePersonScope(previous, options);
	const previousConnection = previous.queriedSelectedConnection;

	const shouldReset =
		!sameScope &&
		!!options.requestedPersonId &&
		previousConnection?.peer.id === options.requestedPersonId &&
		!previousConnection.connectionId;

	if (
		!shouldReset &&
		(!sameScope || (options.queriedSelectedConnection && previousConnection !== options.queriedSelectedConnection))
	) {
		setPrevious(options);
	}

	return shouldReset;
}

type RetainedEligibilityOptions = {
	viewerId: string | null;
	activeOrganizationId: string | null;
	sourceAgentId: string | null;
	resolvedSelectedConnection: Connection | null;
	queriedSelectedConnection: Connection | null;
	normalizedSearch: string;
	eligibility: ReadonlyMap<string, boolean>;
};

function useRetainedEligibility(options: RetainedEligibilityOptions) {
	const { resolvedSelectedConnection, queriedSelectedConnection, normalizedSearch, eligibility } = options;
	const peerId = resolvedSelectedConnection?.peer.id;
	const scope = JSON.stringify([options.viewerId, options.activeOrganizationId, options.sourceAgentId, peerId]);
	const [retained, setRetained] = useState<{ scope: string; value: boolean } | null>(null);
	const value = peerId ? eligibility.get(peerId) : undefined;

	if (options.sourceAgentId && value !== undefined && (retained?.scope !== scope || retained.value !== value)) {
		setRetained({ scope, value });
	}

	if (queriedSelectedConnection || !normalizedSearch || !options.sourceAgentId || !peerId) return undefined;

	return retained?.scope === scope ? retained.value : undefined;
}

function ConnectionsDetail({
	controller,
	requestedPersonLoadFailed,
	resolvingRequestedPerson,
	requestedPersonNotFound,
}: {
	controller: ConnectionsController;
	requestedPersonLoadFailed: boolean;
	resolvingRequestedPerson: boolean;
	requestedPersonNotFound: boolean;
}) {
	const {
		connectionsQuery,
		select,
		organizationName,
		selected,
		ownerAgents,
		ownerAgentsQuery,
		selectedConnection,
		selectedEligibilityError,
		connectionEligibility,
		isSelectedEligibilityPending,
		setSelectedSourceAgentId,
		sourceAgentId,
		viewerId,
		selectedRequest,
		policyDialog,
		setPolicyDialog,
		isMobile,
	} = controller;

	const clearSelection = () => select(null, true);

	if (selected?.kind === "agents")
		return (
			<OwnerAgentsDetail
				agents={ownerAgents}
				error={ownerAgentsQuery.data ? null : ownerAgentsQuery.error}
				isPending={ownerAgentsQuery.isPending}
				onBack={clearSelection}
				onRetry={() => void ownerAgentsQuery.refetch()}
				loadMoreAgents={<LoadMoreAgents agents={ownerAgentsQuery} className="self-start" />}
			/>
		);

	if (selectedConnection)
		return (
			<PersonDetail
				chatEligibilityError={selectedEligibilityError}
				connection={selectedConnection}
				isChatEligibilityFetching={connectionEligibility.isFetching}
				isChatEligibilityPending={isSelectedEligibilityPending}
				key={selectedConnection.peer.id}
				onBack={clearSelection}
				onRemoved={clearSelection}
				onRetryChatEligibility={connectionEligibility.refetch}
				onSourceAgentChange={setSelectedSourceAgentId}
				ownerAgents={ownerAgents}
				loadMoreAgents={<LoadMoreAgents agents={ownerAgentsQuery} className="self-start" />}
				organizationName={organizationName}
				sourceAgentId={sourceAgentId}
				viewerId={viewerId}
			/>
		);

	if (selectedRequest)
		return (
			<RequestDetail
				key={selectedRequest.id}
				onAccepted={() => acceptSelectedRequest(controller, selectedRequest)}
				onBack={clearSelection}
				onCompleted={clearSelection}
				onPolicyActionChange={(action) => setPolicyDialog(policyDialogState(selectedRequest.id, action, isMobile))}
				policyAction={policyActionForRequest(policyDialog, selectedRequest.id)}
				request={selectedRequest}
				viewerId={viewerId}
			/>
		);

	if (requestedPersonLoadFailed)
		return (
			<Empty className="h-full">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersRoundIcon />
					</EmptyMedia>
					<EmptyTitle>Connection could not be loaded</EmptyTitle>
					<EmptyDescription>
						Try loading this connection again, or return to the connections list.
					</EmptyDescription>
					<div className="flex flex-wrap justify-center gap-2 pt-2">
						<Button
							onClick={() =>
								void (connectionsQuery.isFetchNextPageError
									? connectionsQuery.fetchNextPage()
									: connectionsQuery.refetch())
							}
						>
							Try again
						</Button>
						<Button onClick={clearSelection} variant="outline">
							Back to connections
						</Button>
					</div>
				</EmptyHeader>
			</Empty>
		);

	if (resolvingRequestedPerson)
		return (
			<div className="flex h-full items-center justify-center">
				<LoaderIcon aria-label="Loading connection" className="size-6 animate-spin text-muted-foreground" />
			</div>
		);

	if (requestedPersonNotFound)
		return (
			<Empty className="h-full">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersRoundIcon />
					</EmptyMedia>
					<EmptyTitle>Connection not found</EmptyTitle>
					<EmptyDescription>
						This person is not in your connections. Return to the list to choose someone else.
					</EmptyDescription>
					<div className="pt-2">
						<Button onClick={clearSelection} variant="outline">
							Back to connections
						</Button>
					</div>
				</EmptyHeader>
			</Empty>
		);

	return (
		<Empty className="h-full">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<UsersRoundIcon />
				</EmptyMedia>
				<EmptyTitle>Select a connection or request</EmptyTitle>
				<EmptyDescription>
					Review requests and manage shared agents here. To connect with someone new, use Add contact above the
					list.
				</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

function selectedChatEligibility({
	resolvedSelectedConnection,
	sourceAgentId,
	retainedEligibility,
	connectionEligibility,
}: {
	resolvedSelectedConnection: Connection | null;
	sourceAgentId: string | null;
	retainedEligibility: boolean | undefined;
	connectionEligibility: ReturnType<typeof useConnectionEligibility>;
}) {
	const hasSelectedEligibility =
		!!resolvedSelectedConnection &&
		(connectionEligibility.data.has(resolvedSelectedConnection.peer.id) || retainedEligibility !== undefined);

	const selectedEligibilityError =
		sourceAgentId && resolvedSelectedConnection && !hasSelectedEligibility && connectionEligibility.isError
			? connectionEligibility.error
			: null;

	const isSelectedEligibilityPending =
		!!sourceAgentId &&
		!!resolvedSelectedConnection &&
		!hasSelectedEligibility &&
		!selectedEligibilityError &&
		(connectionEligibility.isPending || connectionEligibility.isFetching);

	const selectedConnection = resolvedSelectedConnection
		? {
				...resolvedSelectedConnection,
				canStartCrossOwnerChat:
					connectionEligibility.data.get(resolvedSelectedConnection.peer.id) ?? retainedEligibility ?? false,
			}
		: null;

	return { selectedConnection, selectedEligibilityError, isSelectedEligibilityPending };
}

function resolvedSelection(
	connection: Connection | null,
	request: ConnectionRequest | null,
	view: ConnectionsSearch["view"],
): ConnectionsSelection | null {
	if (connection) return { kind: "person", id: connection.peer.id };

	if (request) return { kind: "request", id: request.id };

	return view === "agents" ? { kind: "agents" } : null;
}

function requestedSelectionKey(
	requestId: string | undefined,
	personId: string | undefined,
	view: ConnectionsSearch["view"],
) {
	if (requestId) return `request:${requestId}`;

	if (personId) return `person:${personId}`;

	return view === "agents" ? "agents" : null;
}

function selectionSearch(selection: ConnectionsSelection | null): ConnectionsSearch {
	if (!selection) return {};

	if (selection.kind === "agents") return { view: "agents" };

	return selection.kind === "person" ? { person: selection.id } : { request: selection.id };
}

function requestedPersonStatus(
	query: ReturnType<typeof useConnections>,
	personId: string | undefined,
	selected: Connection | null,
) {
	if (!personId || selected) return "none";

	if (query.error || query.isFetchNextPageError) return "error";

	if (query.isPending || query.isFetching || query.hasNextPage || query.isFetchingNextPage) return "loading";

	return "missing";
}

function useConnectionLists(viewerId: string | null, activeOrganizationId: string | null, query: string) {
	const ownerAgentsQuery = useOwnedAgents(viewerId ?? undefined);
	const ownerAgents = ownerAgentsQuery.data ?? [];
	const connectionsQuery = useConnections({ activeOrganizationId, viewerId, query });
	const connections = connectionsQuery.data?.pages.flatMap((page) => page.data) ?? [];
	const incomingQuery = useConnectionRequests("incoming", viewerId ?? undefined, "active");
	const outgoingQuery = useConnectionRequests("outgoing", viewerId ?? undefined, "active");

	const requests = [
		...(incomingQuery.data ?? []).filter((request) => request.status === "pending"),
		...(outgoingQuery.data ?? []).filter(
			(request) => request.status === "pending" || request.status === "pending_send_approval",
		),
	];

	const organizationsQuery = useOrganizations(!!viewerId && !!activeOrganizationId);

	const organizationName =
		organizationsQuery.data?.find((organization) => organization.id === activeOrganizationId)?.name ?? null;

	return {
		connectionsQuery,
		connections,
		incomingQuery,
		outgoingQuery,
		requests,
		organizationName,
		ownerAgentsQuery,
		ownerAgents,
	};
}

function useInitialConnectionSelection({
	viewportReady,
	connectionsQuery,
	requestsPending,
	ownerAgentsQuery,
	isMobile,
	requestedPersonId,
	requestedRequestId,
	modal,
	view,
	requests,
	connections,
	intendedSelectionKeyRef,
	navigate,
}: {
	viewportReady: boolean;
	connectionsQuery: ReturnType<typeof useConnections>;
	requestsPending: boolean;
	ownerAgentsQuery: ReturnType<typeof useOwnedAgents>;
	isMobile: boolean;
	requestedPersonId: string | undefined;
	requestedRequestId: string | undefined;
	modal: ConnectionsSearch["modal"];
	view: ConnectionsSearch["view"];
	requests: ConnectionRequest[];
	connections: Connection[];
	intendedSelectionKeyRef: RefObject<string | null>;
	navigate: ReturnType<typeof Route.useNavigate>;
}) {
	const hasAutoSelectedRef = useRef(false);
	useEffect(() => {
		if (
			hasAutoSelectedRef.current ||
			!viewportReady ||
			connectionsQuery.isPending ||
			requestsPending ||
			ownerAgentsQuery.isPending ||
			isMobile ||
			requestedPersonId ||
			requestedRequestId ||
			modal ||
			view
		) {
			return;
		}

		hasAutoSelectedRef.current = true;
		const incoming = requests.find((request) => request.direction === "incoming");

		if (incoming) {
			intendedSelectionKeyRef.current = `request:${incoming.id}`;
			void navigate({ search: { request: incoming.id }, replace: true });
		} else if (connections[0]) {
			intendedSelectionKeyRef.current = `person:${connections[0].peer.id}`;
			void navigate({ search: { person: connections[0].peer.id }, replace: true });
		}
	});
}

function acceptSelectedRequest(controller: ConnectionsController, request: ConnectionRequest) {
	if (controller.intendedSelectionKeyRef.current !== `request:${request.id}`) return;
	controller.setSearch("");

	return controller.select({ kind: "person", id: requestPeer(request).id }, true);
}

function connectionDialogActions(navigate: ReturnType<typeof Route.useNavigate>) {
	const openAdd = () => void navigate({ search: (previous) => ({ ...previous, modal: "add" }), replace: true });

	const closeAdd = () =>
		void navigate({ search: (previous) => ({ ...previous, modal: undefined, add: undefined }), replace: true });

	const openRequestHistory = (tab: ConnectionRequestsTab = "incoming") =>
		void navigate({ search: (previous) => ({ ...previous, modal: "requests", tab }), replace: true });

	const closeRequestHistory = () =>
		void navigate({
			search: (previous) => ({ ...previous, modal: undefined, tab: undefined, history: undefined }),
			replace: true,
		});

	return { openAdd, closeAdd, openRequestHistory, closeRequestHistory };
}
