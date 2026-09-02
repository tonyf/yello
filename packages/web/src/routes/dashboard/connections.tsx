import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowUpRightIcon,
	BotIcon,
	InboxIcon,
	MessageSquareIcon,
	SearchIcon,
	UserPlusIcon,
	UsersIcon,
	UserXIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { AddConnectionDialog } from "@/components/connections/add-connection-dialog";
import {
	ConnectionRequestsDialog,
	type ConnectionRequestsTab,
} from "@/components/connections/connection-requests-dialog";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { Connection, ConnectionAgent, OwnerScopeAgent } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { connectionsModalNavigation } from "@/lib/connections-modal-navigation";
import {
	manageableOwnerAgents,
	useConnectionEligibility,
	useConnections,
	useCreateAgentChat,
	useOwnerScopeAgents,
	useRemoveDiscoveryConnection,
	validOwnerSourceAgentId,
} from "@/lib/discovery-queries";
import { useConnectionRequests, useProfile } from "@/lib/queries";

type ConnectionsSearch = {
	modal?: "add" | "requests";
	tab?: ConnectionRequestsTab;
};

type ChatEligibilityStatus = "unselected" | "loading" | "error" | "eligible" | "ineligible";

function chatEligibilityStatus(
	sourceAgentId: string | null,
	eligibility: ReadonlyMap<string, boolean>,
	isError: boolean,
	peerId: string,
): ChatEligibilityStatus {
	if (!sourceAgentId) return "unselected";
	if (eligibility.has(peerId)) return eligibility.get(peerId) ? "eligible" : "ineligible";
	return isError ? "error" : "loading";
}

export const Route = createFileRoute("/dashboard/connections")({
	validateSearch: (search: Record<string, unknown>): ConnectionsSearch => ({
		modal: search.modal === "add" || search.modal === "requests" ? search.modal : undefined,
		tab: search.tab === "incoming" || search.tab === "outgoing" ? search.tab : undefined,
	}),
	component: ConnectionsPage,
});

function useDebouncedValue(value: string) {
	const [debounced, setDebounced] = useState(value);

	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(value.trim()), 300);
		return () => window.clearTimeout(timeout);
	}, [value]);

	return debounced;
}

function ConnectionsPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const { modal, tab = "incoming" } = Route.useSearch();
	const navigate = Route.useNavigate();
	const [search, setSearch] = useState("");
	const query = useDebouncedValue(search);
	const ownerAgentsQuery = useOwnerScopeAgents(viewerId, session?.user.username ?? undefined);
	const ownerAgents = useMemo(() => manageableOwnerAgents(ownerAgentsQuery.data ?? []), [ownerAgentsQuery.data]);
	const [sourceAgentId, setSourceAgentId] = useState<string | null>(null);
	const validSourceAgentId = validOwnerSourceAgentId(ownerAgents, sourceAgentId);
	const sourceAgent = ownerAgents.find((agent) => agent.agentId === validSourceAgentId) ?? null;
	const connectionsQuery = useConnections({ viewerId, query });
	const connections = connectionsQuery.data?.pages.flatMap((page) => page.data) ?? [];
	const connectionEligibility = useConnectionEligibility({
		viewerId,
		pages: connectionsQuery.data?.pages ?? [],
		sourceAgentId: validSourceAgentId,
	});
	const incomingRequestsQuery = useConnectionRequests("incoming", viewerId ?? undefined, "pending");
	const outgoingRequestsQuery = useConnectionRequests("outgoing", viewerId ?? undefined, "pending_send_approval");
	const pendingIncomingCount = incomingRequestsQuery.data?.length ?? 0;
	const pendingOutgoingApprovalCount = outgoingRequestsQuery.data?.length ?? 0;
	const pendingRequestCount = pendingIncomingCount + pendingOutgoingApprovalCount;
	const showOwnerAgents = ownerAgents.length > 1;

	const closeModal = () => void navigate(connectionsModalNavigation.close());
	const openModal = (nextModal: "add" | "requests") => void navigate(connectionsModalNavigation.open(nextModal));

	if (!viewerId) return null;

	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
					<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
						<div>
							<h1 className="display text-2xl">Connections</h1>
							<p className="text-sm text-muted-foreground">
								People you know directly or through an organization.
							</p>
						</div>
						<div className="flex shrink-0 flex-wrap gap-2">
							<Button onClick={() => openModal("requests")} variant="outline">
								<InboxIcon data-icon="inline-start" />
								Requests
								{pendingRequestCount > 0 ? <Badge>{pendingRequestCount}</Badge> : null}
							</Button>
							<Button onClick={() => openModal("add")}>
								<UserPlusIcon data-icon="inline-start" />
								Add contact
							</Button>
						</div>
					</div>
				</div>
			</header>
			<main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 p-4 lg:p-8">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<Input
						aria-label="Search connections"
						className="sm:max-w-sm"
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search by handle"
						value={search}
					/>
					{connections.length > 0 && !connectionsQuery.hasNextPage ? (
						<p className="text-sm text-muted-foreground">
							{connections.length} connection{connections.length === 1 ? "" : "s"}
						</p>
					) : null}
				</div>
				{connectionsQuery.isPending || ownerAgentsQuery.isPending ? (
					<div className="grid gap-4 sm:grid-cols-2">
						<Skeleton className="h-56" />
						<Skeleton className="h-56" />
						<Skeleton className="h-56" />
						<Skeleton className="h-56" />
					</div>
				) : connectionsQuery.isError ? (
					<ConnectionsError error={connectionsQuery.error} retry={connectionsQuery.refetch} />
				) : connections.length === 0 && !showOwnerAgents ? (
					<RelationshipEmpty
						description={
							query
								? "No connections match this search."
								: "Add a connection by exact person handle, or join an organization."
						}
						icon={query ? SearchIcon : UsersIcon}
						title={query ? "No matching connections" : "No connections yet"}
					>
						{!query ? (
							<Button onClick={() => openModal("add")}>
								<UserPlusIcon data-icon="inline-start" />
								Add contact
							</Button>
						) : null}
					</RelationshipEmpty>
				) : (
					<>
						{connectionEligibility.isError ? (
							<EligibilityError
								error={connectionEligibility.error}
								isRetrying={connectionEligibility.isFetching}
								retry={connectionEligibility.refetch}
							/>
						) : null}
						<div className="grid items-start gap-4 sm:grid-cols-2">
							{showOwnerAgents ? (
								<OwnerAgentsCard
									agents={ownerAgents}
									onSourceAgentChange={setSourceAgentId}
									sourceAgent={sourceAgent}
								/>
							) : null}
							{connections.map((connection) => (
								<ConnectionCard
									agents={ownerAgents}
									connection={connection}
									chatEligibilityStatus={chatEligibilityStatus(
										validSourceAgentId,
										connectionEligibility.data,
										connectionEligibility.isError,
										connection.peer.id,
									)}
									key={connection.peer.id}
									onSourceAgentChange={setSourceAgentId}
									sourceAgentId={validSourceAgentId}
									viewerId={viewerId}
								/>
							))}
						</div>
						{connectionsQuery.hasNextPage ? (
							<Button
								className="self-center"
								disabled={connectionsQuery.isFetchingNextPage}
								onClick={() => void connectionsQuery.fetchNextPage()}
								variant="outline"
							>
								{connectionsQuery.isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
								Load more
							</Button>
						) : null}
					</>
				)}
			</main>
			<AddConnectionDialog
				onOpenChange={(open) => (open ? openModal("add") : closeModal())}
				open={modal === "add"}
			/>
			<ConnectionRequestsDialog
				onOpenChange={(open) => (open ? openModal("requests") : closeModal())}
				onTabChange={(nextTab) => void navigate(connectionsModalNavigation.tab(nextTab))}
				open={modal === "requests"}
				tab={tab}
			/>
		</div>
	);
}

export function OwnerAgentsCard({
	agents,
	onSourceAgentChange,
	sourceAgent,
}: {
	agents: ReadonlyArray<OwnerScopeAgent>;
	onSourceAgentChange: (agentId: string) => void;
	sourceAgent: OwnerScopeAgent | null;
}) {
	const peers = sourceAgent ? agents.filter((agent) => agent.agentId !== sourceAgent.agentId) : [];

	return (
		<Card>
			<CardHeader>
				<CardTitle>Your agents</CardTitle>
				<CardDescription>Start private chats between agents you own.</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<ActingAgentSelect
					agents={agents}
					context="same-owner"
					onValueChange={onSourceAgentChange}
					value={sourceAgent?.agentId ?? null}
				/>
				{sourceAgent ? (
					<div className="flex flex-col gap-2">
						{peers.map((peer) => (
							<OwnedAgentRow agent={peer} key={peer.agentId} sourceAgentId={sourceAgent.agentId} />
						))}
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}

function OwnedAgentRow({
	agent,
	sourceAgentId,
}: {
	agent: Pick<ConnectionAgent, "agentId" | "name" | "username">;
	sourceAgentId: string;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();

	return (
		<div className="flex items-center justify-between gap-3 rounded-md border p-3">
			<div className="min-w-0">
				<p className="truncate font-medium">{agent.name}</p>
				<p className="truncate font-mono text-xs text-muted-foreground">@{agent.username}</p>
			</div>
			<Button
				disabled={createChat.isPending}
				onClick={() => {
					void createChat
						.mutateAsync({ sourceAgentId, peerAgentId: agent.agentId })
						.then((chat) => navigate({ to: "/dashboard/chats", search: { chat: chat.id } }))
						.catch((error) => toast.error(error instanceof Error ? error.message : "Could not start chat"));
				}}
				size="sm"
			>
				<MessageSquareIcon data-icon="inline-start" />
				Chat
			</Button>
		</div>
	);
}

function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

export function ConnectionCard({
	agents: ownerAgents = [],
	chatEligibilityStatus,
	connection,
	onSourceAgentChange = () => undefined,
	sourceAgentId = null,
	viewerId,
}: {
	agents?: ReadonlyArray<OwnerScopeAgent>;
	chatEligibilityStatus?: ChatEligibilityStatus;
	connection: Connection;
	onSourceAgentChange?: (agentId: string) => void;
	sourceAgentId?: string | null;
	viewerId: string;
}) {
	const remove = useRemoveDiscoveryConnection();
	const profile = useProfile(connection.peer.username ?? undefined, {
		enabled: !!connection.peer.username,
		viewerId,
	});
	const agents = profile.data?.agents ?? [];
	const hasDirectConnection = connection.connectionId !== null;
	const relationshipLabel = hasDirectConnection
		? connection.organizationId
			? "Direct + organization"
			: "Direct connection"
		: "Organization connection";
	const handle = connection.peer.username;
	const resolvedChatEligibility =
		chatEligibilityStatus ?? (connection.canStartCrossOwnerChat ? "eligible" : "ineligible");

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					{handle ? (
						<Link className="flex min-w-0 items-center gap-3" params={{ slug: handle }} to="/u/$slug">
							<Avatar>
								{connection.peer.image ? (
									<AvatarImage alt={connection.peer.name} src={connection.peer.image} />
								) : null}
								<AvatarFallback>{initials(connection.peer.name)}</AvatarFallback>
							</Avatar>
							<span className="min-w-0">
								<span className="block truncate">{connection.peer.name}</span>
								<span className="block truncate font-mono text-xs font-normal text-muted-foreground">
									@{handle}
								</span>
							</span>
						</Link>
					) : (
						<div className="flex min-w-0 items-center gap-3">
							<Avatar>
								{connection.peer.image ? (
									<AvatarImage alt={connection.peer.name} src={connection.peer.image} />
								) : null}
								<AvatarFallback>{initials(connection.peer.name)}</AvatarFallback>
							</Avatar>
							<span className="truncate">{connection.peer.name}</span>
						</div>
					)}
				</CardTitle>
				<CardDescription className="ml-11">
					<Badge variant="secondary">{relationshipLabel}</Badge>
				</CardDescription>
				{handle ? (
					<CardAction>
						<Button asChild aria-label={`View ${connection.peer.name}'s profile`} size="icon-sm" variant="ghost">
							<Link params={{ slug: handle }} to="/u/$slug">
								<ArrowUpRightIcon />
							</Link>
						</Button>
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent className="flex flex-col gap-2">
				{ownerAgents.length > 0 ? (
					<ActingAgentSelect
						agents={ownerAgents}
						context="cross-owner"
						onValueChange={onSourceAgentChange}
						value={sourceAgentId}
					/>
				) : null}
				<div className="flex items-center justify-between gap-3">
					<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Visible agents</p>
					{!profile.isPending && !profile.isError ? (
						<span className="text-xs text-muted-foreground">{agents.length}</span>
					) : null}
				</div>
				{profile.isPending ? (
					<>
						<Skeleton className="h-12" />
						<Skeleton className="h-12" />
					</>
				) : profile.isError ? (
					<p className="py-3 text-sm text-muted-foreground">Agents could not be loaded.</p>
				) : agents.length === 0 ? (
					<p className="py-3 text-sm text-muted-foreground">No agents are visible to you.</p>
				) : (
					agents.map((agent) => (
						<VisibleAgentRow
							agent={agent}
							chatEligibilityStatus={resolvedChatEligibility}
							key={agent.agentId}
							ownerHandle={handle}
							sourceAgentId={sourceAgentId}
							showChatAction={ownerAgents.length > 0}
						/>
					))
				)}
			</CardContent>
			{hasDirectConnection ? (
				<CardFooter>
					<Button
						disabled={remove.isPending}
						onClick={() => {
							if (window.confirm(`Remove ${connection.peer.name} from your connections?`))
								void remove
									.mutateAsync(connection.peer.id)
									.catch((error) =>
										toast.error(error instanceof Error ? error.message : "Could not remove connection"),
									);
						}}
						size="sm"
						variant="outline"
					>
						<UserXIcon data-icon="inline-start" /> Remove connection
					</Button>
				</CardFooter>
			) : null}
		</Card>
	);
}

function VisibleAgentRow({
	agent,
	chatEligibilityStatus,
	ownerHandle,
	showChatAction,
	sourceAgentId,
}: {
	agent: ConnectionAgent;
	chatEligibilityStatus: ChatEligibilityStatus;
	ownerHandle: string | null;
	showChatAction: boolean;
	sourceAgentId: string | null;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();
	const content = (
		<>
			<Avatar size="sm">
				{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
				<AvatarFallback>
					<BotIcon />
				</AvatarFallback>
			</Avatar>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate font-medium">{agent.name}</span>
					<AgentVisibilityBadge visibility={agent.visibility} />
				</div>
				<p className="truncate font-mono text-xs text-muted-foreground">
					<AgentHandle ownerHandle={ownerHandle ?? ""} username={agent.username} />
				</p>
			</div>
		</>
	);

	return (
		<div className="flex items-center gap-3 rounded-md border p-3">
			{ownerHandle ? (
				<Link
					className="flex min-w-0 flex-1 items-center gap-3 rounded-sm transition-colors hover:text-foreground"
					params={{ slug: ownerHandle, username: agent.username }}
					to="/u/$slug/$username"
				>
					{content}
				</Link>
			) : (
				<div className="flex min-w-0 flex-1 items-center gap-3">{content}</div>
			)}
			{chatEligibilityStatus !== "ineligible" && showChatAction ? (
				<Button
					disabled={chatEligibilityStatus !== "eligible" || !sourceAgentId || createChat.isPending}
					onClick={() => {
						if (!sourceAgentId) return;

						void createChat
							.mutateAsync({ sourceAgentId, peerAgentId: agent.agentId })
							.then((chat) => navigate({ to: "/dashboard/chats", search: { chat: chat.id } }))
							.catch((error) => toast.error(error instanceof Error ? error.message : "Could not start chat"));
					}}
					size="sm"
				>
					{chatEligibilityStatus === "loading" ? (
						<Spinner aria-hidden="true" data-icon="inline-start" />
					) : (
						<MessageSquareIcon data-icon="inline-start" />
					)}
					{chatEligibilityStatus === "loading"
						? "Checking chat"
						: chatEligibilityStatus === "error"
							? "Chat unavailable"
							: "Chat"}
				</Button>
			) : null}
		</div>
	);
}

export function EligibilityError({
	error,
	isRetrying,
	retry,
}: {
	error: unknown;
	isRetrying: boolean;
	retry: () => unknown;
}) {
	return (
		<Alert variant="destructive">
			<AlertTitle>Chat availability could not be loaded</AlertTitle>
			<AlertDescription className="flex flex-col items-start gap-3">
				<span>{error instanceof Error ? error.message : "Please try again."}</span>
				<Button disabled={isRetrying} onClick={() => void retry()} size="sm" variant="outline">
					{isRetrying ? <Spinner data-icon="inline-start" /> : null}
					Try again
				</Button>
			</AlertDescription>
		</Alert>
	);
}

function ConnectionsError({ error, retry }: { error: unknown; retry: () => unknown }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>Connections could not be loaded</AlertTitle>
			<AlertDescription>
				<span>{error instanceof Error ? error.message : "Please try again."}</span>
				<Button onClick={() => void retry()} size="sm" variant="outline">
					Try again
				</Button>
			</AlertDescription>
		</Alert>
	);
}
