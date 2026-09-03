import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon, UserPlusIcon, UsersRoundIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
import { PageEmpty } from "@/components/page-empty";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { useIsMobile } from "@/hooks/use-mobile";
import type { Connection } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { shouldFetchNextConnectionPage } from "@/lib/connection-deep-link";
import { useConnectionEligibility, useConnections } from "@/lib/discovery-queries";
import { useConnectionRequests, useOrganizations, useOwnedAgents } from "@/lib/queries";

type ConnectionsSearch = {
	modal?: "add" | "requests";
	person?: string;
	request?: string;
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

export const Route = createFileRoute("/dashboard/connections")({
	validateSearch: (search: Record<string, unknown>): ConnectionsSearch => ({
		modal: search.modal === "add" || search.modal === "requests" ? search.modal : undefined,
		person: typeof search.person === "string" ? search.person : undefined,
		request: typeof search.request === "string" ? search.request : undefined,
		tab: search.tab === "outgoing" ? "outgoing" : search.tab === "incoming" ? "incoming" : undefined,
		view: search.view === "agents" ? "agents" : undefined,
	}),
	component: ConnectionsPage,
});

function useDebouncedValue(value: string) {
	const [debounced, setDebounced] = useState(value);

	useEffect(() => {
		if (!value) {
			setDebounced("");
			return;
		}
		const timeout = window.setTimeout(() => setDebounced(value.trim()), 300);
		return () => window.clearTimeout(timeout);
	}, [value]);

	return debounced;
}

function ConnectionsPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const activeOrganizationId = session?.session.activeOrganizationId ?? null;
	const {
		modal,
		person: requestedPersonId,
		request: requestedRequestId,
		tab: requestHistoryTab,
		view,
	} = Route.useSearch();
	const navigate = Route.useNavigate();
	const isMobile = useIsMobile();
	const [search, setSearch] = useState("");
	const [policyDialog, setPolicyDialog] = useState<PolicyDialogState>(null);
	const ownerAgentsQuery = useOwnedAgents(viewerId ?? undefined);
	const ownerAgents = ownerAgentsQuery.data ?? [];
	const [selectedSourceAgentId, setSelectedSourceAgentId] = useState<string | null>(null);
	const sourceAgentId = ownerAgents.some((agent) => agent.agentId === selectedSourceAgentId)
		? selectedSourceAgentId
		: null;
	const [viewportReady, setViewportReady] = useState(false);
	const normalizedSearch = search.trim().toLowerCase();
	const query = useDebouncedValue(normalizedSearch);

	const connectionsQuery = useConnections({ activeOrganizationId, viewerId, query });
	const connections = connectionsQuery.data?.pages.flatMap((page) => page.data) ?? [];
	const connectionEligibility = useConnectionEligibility({
		viewerId,
		pages: connectionsQuery.data?.pages ?? [],
		sourceAgentId,
	});
	const isSearching =
		normalizedSearch !== query || (connectionsQuery.isFetching && !connectionsQuery.isFetchingNextPage);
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

	const queriedSelectedConnection = connections.find((connection) => connection.peer.id === requestedPersonId) ?? null;
	const resolvedPersonSelectionRef = useRef<{
		viewerId: string | null;
		organizationId: string | null;
		connection: Connection;
	} | null>(null);
	if (queriedSelectedConnection) {
		resolvedPersonSelectionRef.current = {
			viewerId,
			organizationId: activeOrganizationId,
			connection: queriedSelectedConnection,
		};
	}
	const resolvedSelectedConnection =
		queriedSelectedConnection ??
		(normalizedSearch &&
		resolvedPersonSelectionRef.current?.viewerId === viewerId &&
		resolvedPersonSelectionRef.current?.organizationId === activeOrganizationId &&
		resolvedPersonSelectionRef.current.connection.peer.id === requestedPersonId
			? resolvedPersonSelectionRef.current.connection
			: null);
	const resolvedEligibilityRef = useRef<{
		viewerId: string | null;
		organizationId: string | null;
		peerId: string;
		sourceAgentId: string;
		value: boolean;
	} | null>(null);
	if (
		resolvedSelectedConnection &&
		sourceAgentId &&
		connectionEligibility.data.has(resolvedSelectedConnection.peer.id)
	) {
		resolvedEligibilityRef.current = {
			viewerId,
			organizationId: activeOrganizationId,
			peerId: resolvedSelectedConnection.peer.id,
			sourceAgentId,
			value: connectionEligibility.data.get(resolvedSelectedConnection.peer.id) ?? false,
		};
	}
	const retainedEligibility =
		!queriedSelectedConnection &&
		normalizedSearch &&
		resolvedSelectedConnection &&
		sourceAgentId &&
		resolvedEligibilityRef.current?.viewerId === viewerId &&
		resolvedEligibilityRef.current?.organizationId === activeOrganizationId &&
		resolvedEligibilityRef.current.peerId === resolvedSelectedConnection.peer.id &&
		resolvedEligibilityRef.current.sourceAgentId === sourceAgentId
			? resolvedEligibilityRef.current.value
			: undefined;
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
	const selectedRequest = requests.find((request) => request.id === requestedRequestId) ?? null;
	const selected: ConnectionsSelection | null = resolvedSelectedConnection
		? { kind: "person", id: resolvedSelectedConnection.peer.id }
		: selectedRequest
			? { kind: "request", id: selectedRequest.id }
			: view === "agents"
				? { kind: "agents" }
				: null;
	const routeSelectionKey = requestedRequestId
		? `request:${requestedRequestId}`
		: requestedPersonId
			? `person:${requestedPersonId}`
			: view === "agents"
				? "agents"
				: null;
	const lastRouteSelectionKeyRef = useRef(routeSelectionKey);
	const intendedSelectionKeyRef = useRef(routeSelectionKey);
	const previousOrganizationIdRef = useRef(activeOrganizationId);
	const previousViewerIdRef = useRef(viewerId);
	const scopedPersonSelectionRef = useRef<{
		viewerId: string;
		organizationId: string | null;
		personId: string;
		isDirect: boolean;
	} | null>(null);
	if (lastRouteSelectionKeyRef.current !== routeSelectionKey) {
		lastRouteSelectionKeyRef.current = routeSelectionKey;
		intendedSelectionKeyRef.current = routeSelectionKey;
	}
	if (
		previousViewerIdRef.current === viewerId &&
		previousOrganizationIdRef.current === activeOrganizationId &&
		queriedSelectedConnection &&
		requestedPersonId &&
		viewerId
	) {
		scopedPersonSelectionRef.current = {
			viewerId,
			organizationId: activeOrganizationId,
			personId: requestedPersonId,
			isDirect: !!queriedSelectedConnection.connectionId,
		};
	}
	const organizationChanged = previousOrganizationIdRef.current !== activeOrganizationId;
	const viewerChanged = previousViewerIdRef.current !== viewerId;
	const shouldResetScopedPerson =
		(organizationChanged || viewerChanged) &&
		!!requestedPersonId &&
		scopedPersonSelectionRef.current?.viewerId === previousViewerIdRef.current &&
		scopedPersonSelectionRef.current?.organizationId === previousOrganizationIdRef.current &&
		scopedPersonSelectionRef.current.personId === requestedPersonId &&
		!scopedPersonSelectionRef.current.isDirect;

	useEffect(() => {
		setViewportReady(true);
	}, []);

	useEffect(() => {
		if (shouldResetScopedPerson) {
			intendedSelectionKeyRef.current = null;
			setPolicyDialog(null);
			void navigate({
				search: (previous) => ({ ...previous, person: undefined }),
				replace: true,
			});
			return;
		}
		previousOrganizationIdRef.current = activeOrganizationId;
		previousViewerIdRef.current = viewerId;
	}, [activeOrganizationId, navigate, shouldResetScopedPerson, viewerId]);

	useEffect(() => {
		if (
			shouldResetScopedPerson ||
			!shouldFetchNextConnectionPage({
				requestedPersonId,
				hasSelectedConnection: !!queriedSelectedConnection,
				search: normalizedSearch,
				hasNextPage: connectionsQuery.hasNextPage,
				isFetchingNextPage: connectionsQuery.isFetchingNextPage,
				isFetchNextPageError: connectionsQuery.isFetchNextPageError,
			})
		)
			return;
		void connectionsQuery.fetchNextPage();
	}, [
		connectionsQuery.fetchNextPage,
		connectionsQuery.hasNextPage,
		connectionsQuery.isFetchNextPageError,
		connectionsQuery.isFetchingNextPage,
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
			search:
				selection === null
					? {}
					: selection.kind === "agents"
						? { view: "agents" }
						: selection.kind === "person"
							? { person: selection.id }
							: { request: selection.id },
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
		setPolicyDialog(null);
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
	const hasAutoSelectedRef = useRef(false);
	const requestsPending = incomingQuery.isPending || outgoingQuery.isPending;
	const hasUsableRelationshipData = connections.length > 0 || requests.length > 0 || ownerAgents.length >= 2;
	const loading =
		!hasUsableRelationshipData && (connectionsQuery.isPending || requestsPending || ownerAgentsQuery.isPending);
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
		if (incoming) void select({ kind: "request", id: incoming.id }, true);
		else if (connections[0]) void select({ kind: "person", id: connections[0].peer.id }, true);
		else if (ownerAgents.length >= 2) void select({ kind: "agents" }, true);
	});

	if (!viewerId) return null;

	const openAdd = () => void navigate({ search: (previous) => ({ ...previous, modal: "add" }), replace: true });
	const closeAdd = () => void navigate({ search: (previous) => ({ ...previous, modal: undefined }), replace: true });
	const openRequestHistory = (tab: ConnectionRequestsTab = "incoming") =>
		void navigate({ search: (previous) => ({ ...previous, modal: "requests", tab }), replace: true });
	const closeRequestHistory = () =>
		void navigate({
			search: (previous) => ({ ...previous, modal: undefined, tab: undefined }),
			replace: true,
		});
	const addDialog = (
		<AddConnectionDialog onOpenChange={(open) => (open ? openAdd() : closeAdd())} open={modal === "add"} />
	);
	const dialogs = (
		<>
			{addDialog}
			<ConnectionRequestsDialog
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

	if (loading) {
		return renderPage(
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>,
		);
	}

	const connectionError = connectionsQuery.error;
	const requestError = incomingQuery.error ?? outgoingQuery.error;
	const refreshingRelationships = connectionsQuery.isFetching || incomingQuery.isFetching || outgoingQuery.isFetching;
	const nothingYet =
		!query &&
		!requestedPersonId &&
		!requestedRequestId &&
		!view &&
		!connectionError &&
		!requestError &&
		!ownerAgentsQuery.error &&
		!refreshingRelationships &&
		connections.length === 0 &&
		requests.length === 0 &&
		ownerAgents.length < 2;

	if (nothingYet) {
		return renderPage(
			<div className="flex flex-1 flex-col">
				<header className="border-b px-4 py-4 lg:px-6 lg:py-5">
					<h1 className="display text-2xl">Connections</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						People you know directly or through an organization.
					</p>
				</header>
				<PageEmpty
					className="min-h-0 border-none px-6 py-12"
					description="Add someone by their Yello handle. Once they accept, your public agents can discover and chat with theirs."
					icon={UsersRoundIcon}
					title="Connect with someone you know"
				>
					<div className="flex flex-wrap justify-center gap-2">
						<Button onClick={openAdd}>
							<UserPlusIcon data-icon="inline-start" />
							Add contact
						</Button>
						<Button onClick={() => openRequestHistory()} variant="outline">
							Request history
						</Button>
					</div>
				</PageEmpty>
			</div>,
		);
	}

	const list = (
		<PeopleList
			connectionError={connectionError}
			connections={connections}
			hasNextPage={!isSearching && connectionsQuery.hasNextPage}
			isFetchingNextPage={connectionsQuery.isFetchingNextPage}
			isPending={connectionsQuery.isPending}
			isSearching={isSearching}
			onAddContact={openAdd}
			onLoadMore={() => void connectionsQuery.fetchNextPage()}
			onRetryConnections={() => void connectionsQuery.refetch()}
			onRetryRequests={() => void Promise.all([incomingQuery.refetch(), outgoingQuery.refetch()])}
			onSearchChange={setSearch}
			onSelect={(selection) => void select(selection)}
			onViewRequestHistory={() => openRequestHistory()}
			organizationName={organizationName}
			requestError={requestError}
			requests={requests}
			search={search}
			selected={selected}
		/>
	);
	const resolvingRequestedPerson =
		!!requestedPersonId &&
		!resolvedSelectedConnection &&
		!connectionError &&
		!connectionsQuery.isFetchNextPageError &&
		(connectionsQuery.isPending ||
			connectionsQuery.isFetching ||
			connectionsQuery.hasNextPage ||
			connectionsQuery.isFetchingNextPage);
	const requestedPersonLoadFailed =
		!!requestedPersonId &&
		!resolvedSelectedConnection &&
		(!!connectionError || connectionsQuery.isFetchNextPageError);
	const requestedPersonNotFound =
		!!requestedPersonId &&
		!resolvedSelectedConnection &&
		!connectionError &&
		!connectionsQuery.isPending &&
		!connectionsQuery.isFetching &&
		!connectionsQuery.hasNextPage &&
		!connectionsQuery.isFetchingNextPage &&
		!connectionsQuery.isFetchNextPageError;

	const detail =
		selected?.kind === "agents" ? (
			<OwnerAgentsDetail
				agents={ownerAgents}
				error={ownerAgentsQuery.error}
				isPending={ownerAgentsQuery.isPending}
				onBack={() => void select(null, true)}
				onRetry={() => void ownerAgentsQuery.refetch()}
			/>
		) : selectedConnection ? (
			<PersonDetail
				chatEligibilityError={selectedEligibilityError}
				connection={selectedConnection}
				isChatEligibilityFetching={connectionEligibility.isFetching}
				isChatEligibilityPending={isSelectedEligibilityPending}
				key={selectedConnection.peer.id}
				onBack={() => void select(null, true)}
				onRemoved={() => void select(null, true)}
				onRetryChatEligibility={connectionEligibility.refetch}
				onSourceAgentChange={setSelectedSourceAgentId}
				ownerAgents={ownerAgents}
				organizationName={organizationName}
				sourceAgentId={sourceAgentId}
				viewerId={viewerId}
			/>
		) : selectedRequest ? (
			<RequestDetail
				key={selectedRequest.id}
				onAccepted={() => {
					if (intendedSelectionKeyRef.current !== `request:${selectedRequest.id}`) return;
					setSearch("");
					return select({ kind: "person", id: requestPeer(selectedRequest).id }, true);
				}}
				onBack={() => void select(null, true)}
				onCompleted={() => select(null, true)}
				onPolicyActionChange={(action) => setPolicyDialog(policyDialogState(selectedRequest.id, action, isMobile))}
				policyAction={policyActionForRequest(policyDialog, selectedRequest.id)}
				request={selectedRequest}
				viewerId={viewerId}
			/>
		) : requestedPersonLoadFailed ? (
			<Empty className="h-full border-none">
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
						<Button onClick={() => void select(null, true)} variant="outline">
							Back to connections
						</Button>
					</div>
				</EmptyHeader>
			</Empty>
		) : resolvingRequestedPerson ? (
			<div className="flex h-full items-center justify-center">
				<LoaderIcon aria-label="Loading connection" className="size-6 animate-spin text-muted-foreground" />
			</div>
		) : requestedPersonNotFound ? (
			<Empty className="h-full border-none">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersRoundIcon />
					</EmptyMedia>
					<EmptyTitle>Connection not found</EmptyTitle>
					<EmptyDescription>
						This person is not in your connections. Return to the list to choose someone else.
					</EmptyDescription>
					<div className="pt-2">
						<Button onClick={() => void select(null, true)} variant="outline">
							Back to connections
						</Button>
					</div>
				</EmptyHeader>
			</Empty>
		) : (
			<Empty className="h-full border-none">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersRoundIcon />
					</EmptyMedia>
					<EmptyTitle>Select a person</EmptyTitle>
					<EmptyDescription>
						Choose someone to see how you are connected and which agents they share.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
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
						<ResizablePanel defaultSize="30%" maxSize="42%" minSize="16rem" style={{ overflow: "hidden" }}>
							{list}
						</ResizablePanel>
						<ResizableHandle />
						<ResizablePanel style={{ overflow: "hidden" }}>{detail}</ResizablePanel>
					</ResizablePanelGroup>
				)}
			</div>
		</div>,
	);
}
