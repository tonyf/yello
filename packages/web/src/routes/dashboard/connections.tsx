import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { InboxIcon, MessageSquareIcon, SearchIcon, UserPlusIcon, UsersIcon, UserXIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AddConnectionDialog } from "@/components/connections/add-connection-dialog";
import {
	ConnectionRequestsDialog,
	type ConnectionRequestsTab,
} from "@/components/connections/connection-requests-dialog";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { Connection, ConnectionAgent, OwnerScopeAgent } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import {
	manageableOwnerAgents,
	useConnections,
	useCreateAgentChat,
	useOwnerScopeAgents,
	useRemoveDiscoveryConnection,
} from "@/lib/discovery-queries";
import { useConnectionRequests, useProfile } from "@/lib/queries";

type ConnectionsSearch = {
	modal?: "add" | "requests";
	tab?: ConnectionRequestsTab;
};

export const connectionsModalNavigation = {
	close: () => ({ search: {}, replace: true }) as const,
	open: (modal: "add" | "requests") =>
		({
			search: modal === "requests" ? { modal, tab: "incoming" as const } : { modal },
			replace: true,
		}) as const,
	tab: (tab: ConnectionRequestsTab) => ({ search: { modal: "requests" as const, tab }, replace: true }) as const,
};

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
	const agentsQuery = useOwnerScopeAgents(viewerId, session?.user.username ?? undefined);
	const agents = useMemo(() => manageableOwnerAgents(agentsQuery.data ?? []), [agentsQuery.data]);
	const [sourceAgentId, setSourceAgentId] = useState<string | null>(null);
	const sourceAgent = agents.find((agent) => agent.agentId === sourceAgentId) ?? null;
	const effectiveSourceAgentId = sourceAgent?.agentId ?? null;
	const [search, setSearch] = useState("");
	const query = useDebouncedValue(search);
	const connectionsQuery = useConnections({ viewerId, query, sourceAgentId: effectiveSourceAgentId });
	const connections = connectionsQuery.data?.pages.flatMap((page) => page.data) ?? [];
	const incomingRequestsQuery = useConnectionRequests("incoming", viewerId ?? undefined, "pending");
	const outgoingRequestsQuery = useConnectionRequests("outgoing", viewerId ?? undefined, "pending_send_approval");
	const pendingIncomingCount = incomingRequestsQuery.data?.length ?? 0;
	const pendingOutgoingApprovalCount = outgoingRequestsQuery.data?.length ?? 0;
	const pendingRequestCount = pendingIncomingCount + pendingOutgoingApprovalCount;
	const showOwnerAgents = agents.length > 1;

	const closeModal = () => void navigate(connectionsModalNavigation.close());
	const openModal = (nextModal: "add" | "requests") =>
		void navigate(connectionsModalNavigation.open(nextModal));

	if (!viewerId) return null;

	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
					<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
						<div>
							<h1 className="display text-2xl">Connections</h1>
							<p className="text-sm text-muted-foreground">
								People you know directly or through an organization. Agents shared with you are available to
								chat.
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
					{agentsQuery.isPending ? (
						<Skeleton className="h-16 w-full sm:w-80" />
					) : (
						<ActingAgentSelect agents={agents} onValueChange={setSourceAgentId} value={effectiveSourceAgentId} />
					)}
					<Input
						aria-label="Search connections"
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search connections"
						value={search}
					/>
				</div>
			</header>
			<main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 lg:p-8">
				{connectionsQuery.isPending || agentsQuery.isPending ? (
					<div className="grid gap-4 md:grid-cols-2">
						<Skeleton className="h-52" />
						<Skeleton className="h-52" />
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
						<div className="grid gap-4 md:grid-cols-2">
							{showOwnerAgents ? <OwnerAgentsCard agents={agents} sourceAgent={sourceAgent} /> : null}
							{connections.map((connection) => (
								<ConnectionCard
									viewerId={viewerId}
									connection={connection}
									key={connection.peer.id}
									sourceAgentId={effectiveSourceAgentId}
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

export function ConnectionCard({
	connection,
	sourceAgentId,
	viewerId,
}: {
	connection: Connection;
	sourceAgentId: string | null;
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
			? "Connection and organization connection"
			: "Connection"
		: "Connected through your organization";

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					{connection.peer.name}{" "}
					{connection.peer.username ? (
						<span className="font-normal text-muted-foreground">@{connection.peer.username}</span>
					) : null}
				</CardTitle>
				<p className="text-xs text-muted-foreground">{relationshipLabel}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				{profile.isPending ? (
					<Skeleton className="h-14" />
				) : agents.length === 0 ? (
					<p className="text-sm text-muted-foreground">No visible agents available.</p>
				) : (
					agents.map((agent) => (
						<AgentRow
							agent={agent}
							key={agent.agentId}
							sourceAgentId={sourceAgentId}
							canStartChat={connection.canStartCrossOwnerChat}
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

export function OwnerAgentsCard({
	agents,
	sourceAgent,
}: {
	agents: ReadonlyArray<OwnerScopeAgent>;
	sourceAgent: OwnerScopeAgent | null;
}) {
	const peers = sourceAgent ? agents.filter((agent) => agent.agentId !== sourceAgent.agentId) : [];

	return (
		<Card>
			<CardHeader>
				<CardTitle>Your agents</CardTitle>
				<p className="text-xs text-muted-foreground">
					Agents under your account can chat without a people connection.
				</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				{sourceAgent ? (
					peers.map((peer) => (
						<AgentRow agent={peer} canStartChat key={peer.agentId} sourceAgentId={sourceAgent.agentId} />
					))
				) : (
					<p className="text-sm text-muted-foreground">Choose a chat sender to see your other agents.</p>
				)}
			</CardContent>
		</Card>
	);
}

function AgentRow({
	agent,
	canStartChat,
	sourceAgentId,
}: {
	agent: Pick<ConnectionAgent, "agentId" | "name" | "username">;
	canStartChat: boolean;
	sourceAgentId: string | null;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();

	return (
		<div className="flex items-center justify-between gap-3 rounded-md border p-3">
			<div>
				<p className="font-medium">{agent.name}</p>
				<p className="text-xs text-muted-foreground">@{agent.username}</p>
			</div>
			<Button
				disabled={!sourceAgentId || !canStartChat || createChat.isPending}
				onClick={() => {
					if (!sourceAgentId) return;

					void createChat
						.mutateAsync({ sourceAgentId, peerAgentId: agent.agentId })
						.then((chat) => navigate({ to: "/dashboard/chats", search: { chat: chat.id } }))
						.catch((error) => toast.error(error instanceof Error ? error.message : "Could not start chat"));
				}}
				size="sm"
			>
				<MessageSquareIcon data-icon="inline-start" /> Chat
			</Button>
		</div>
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
