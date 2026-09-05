import { HistoryIcon, UserPlusIcon } from "lucide-react";
import type { ConnectionRequest } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SidebarInput } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Connection } from "@/lib/api-types";
import { connectionRelationship } from "@/lib/connection-relationship";
import { cn } from "@/lib/utils";

export type ConnectionsSelection =
	| { kind: "agents" }
	| { kind: "person"; id: string }
	| { kind: "request"; id: string };

export function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

export function requestPeer(request: ConnectionRequest) {
	return request.direction === "outgoing" ? request.toUser : request.fromUser;
}

export function PeopleList({
	connections,
	requests,
	organizationName,
	search,
	selected,
	isPending,
	isSearching = false,
	hasNextPage,
	isFetchingNextPage,
	onAddContact,
	onLoadMore,
	onRetryRequests,
	onRetryConnections,
	onSearchChange,
	onSelect,
	onViewRequestHistory,
	requestError,
	connectionError,
}: {
	connections: Connection[];
	requests: ConnectionRequest[];
	organizationName: string | null;
	search: string;
	selected: ConnectionsSelection | null;
	isPending: boolean;
	isSearching?: boolean;
	isRequestsPending?: boolean;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	onAddContact: () => void;
	onLoadMore: () => void;
	onRetryRequests: () => void;
	onRetryConnections: () => void;
	onSearchChange: (value: string) => void;
	onSelect: (selection: ConnectionsSelection) => void;
	onViewRequestHistory: () => void;
	requestError: Error | null;
	connectionError: Error | null;
}) {
	const query = search.trim();
	return (
		<div className="workspace-list flex h-full min-h-0 flex-col bg-background">
			<div className="workspace-list-header flex flex-col gap-3 border-b bg-card p-4">
				<div className="flex items-center justify-between gap-2">
					<h1 className="workspace-panel-title">Connections</h1>
					<div className="flex shrink-0 items-center gap-1">
						<TooltipProvider>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button onClick={onAddContact} aria-label="Add contact" size="icon-sm" variant="ghost">
										<UserPlusIcon data-icon="inline-start" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>Add contact</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										aria-label="Request history"
										onClick={onViewRequestHistory}
										size="sm"
										variant="ghost"
									>
										<HistoryIcon />
										<span className="sr-only">Requests</span>
										{requests.length > 0 ? <Badge>{requests.length}</Badge> : null}
									</Button>
								</TooltipTrigger>
								<TooltipContent>Connection requests</TooltipContent>
							</Tooltip>
						</TooltipProvider>
					</div>
				</div>
				<p className="text-xs text-muted-foreground">Choose who your agents can collaborate with.</p>
				<div className="relative">
					<SidebarInput
						aria-label="Search connections"
						className={cn(isSearching && "pr-8")}
						onChange={(event) => onSearchChange(event.target.value)}
						placeholder="Filter people by handle"
						value={search}
					/>
					{isSearching ? (
						<Spinner aria-label="Searching connections" className="absolute top-1/2 right-2 -translate-y-1/2" />
					) : null}
				</div>
			</div>
			<div aria-busy={isSearching} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				{requestError ? (
					<div className="p-3">
						<Alert>
							<AlertTitle>Requests unavailable</AlertTitle>
							<AlertDescription className="flex flex-col items-start gap-2">
								<span>Your connections are still available.</span>
								<Button onClick={onRetryRequests} size="sm" variant="outline">
									Try again
								</Button>
							</AlertDescription>
						</Alert>
					</div>
				) : null}
				<PeopleResults
					onAddContact={onAddContact}
					connections={connections}
					connectionError={connectionError}
					hasNextPage={hasNextPage}
					isFetchingNextPage={isFetchingNextPage}
					isPending={isPending}
					onLoadMore={onLoadMore}
					onRetry={onRetryConnections}
					onSelect={onSelect}
					organizationName={organizationName}
					query={query}
					selected={selected}
				/>
			</div>
		</div>
	);
}

function PeopleResults({
	onAddContact,
	connections,
	connectionError,
	hasNextPage,
	isFetchingNextPage,
	isPending,
	onLoadMore,
	onRetry,
	onSelect,
	organizationName,
	query,
	selected,
}: {
	onAddContact: () => void;
	connections: Connection[];
	connectionError: Error | null;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	isPending: boolean;
	onLoadMore: () => void;
	onRetry: () => void;
	onSelect: (selection: ConnectionsSelection) => void;
	organizationName: string | null;
	query: string;
	selected: ConnectionsSelection | null;
}) {
	if (connectionError) {
		return (
			<div className="p-3">
				<Alert variant="destructive">
					<AlertTitle>Connections could not be loaded</AlertTitle>
					<AlertDescription className="flex flex-col items-start gap-2">
						<span>{connectionError.message || "Please try again."}</span>
						<Button onClick={onRetry} size="sm" variant="outline">
							Try again
						</Button>
					</AlertDescription>
				</Alert>
			</div>
		);
	}

	if (isPending) {
		return (
			<div className="flex flex-col gap-2 p-3">
				<Skeleton className="h-16" />
				<Skeleton className="h-16" />
				<Skeleton className="h-16" />
			</div>
		);
	}

	if (connections.length === 0) {
		return <PeopleEmptyState query={query} onAddContact={onAddContact} />;
	}

	return (
		<>
			{connections.map((connection) => (
				<PersonRow
					connection={connection}
					isActive={selected?.kind === "person" && selected.id === connection.peer.id}
					key={connection.peer.id}
					onSelect={() => onSelect({ kind: "person", id: connection.peer.id })}
					organizationName={organizationName}
				/>
			))}
			{hasNextPage ? (
				<div className="flex justify-center p-3">
					<Button disabled={isFetchingNextPage} onClick={onLoadMore} size="sm" variant="outline">
						{isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
						Load more
					</Button>
				</div>
			) : null}
		</>
	);
}

function PeopleEmptyState({ query, onAddContact }: { query: string; onAddContact: () => void }) {
	return (
		<div className="workspace-recessed flex flex-1 flex-col items-center justify-center px-5 py-6 text-center">
			<p className="text-sm text-muted-foreground">{query ? "No matching connections" : "Nobody here yet"}</p>
			{query ? <p className="mt-1 text-xs text-muted-foreground">Try another handle.</p> : null}
			{!query ? (
				<Button onClick={onAddContact} className="mt-4">
					<UserPlusIcon data-icon="inline-start" />
					Add someone
				</Button>
			) : null}
		</div>
	);
}

function rowClassName(isActive: boolean) {
	return cn(
		"flex w-full shrink-0 items-center gap-3 border-b px-4 py-3 text-left text-sm leading-tight transition-colors last:border-b-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
		isActive && "bg-sidebar-accent text-sidebar-accent-foreground",
	);
}

function PersonRow({
	connection,
	isActive,
	onSelect,
	organizationName,
}: {
	connection: Connection;
	isActive: boolean;
	onSelect: () => void;
	organizationName: string | null;
}) {
	const { peer } = connection;

	return (
		<button
			aria-current={isActive ? "true" : undefined}
			className={rowClassName(isActive)}
			onClick={onSelect}
			type="button"
		>
			<Avatar>
				{peer.image ? <AvatarImage alt={peer.name} src={peer.image} /> : null}
				<AvatarFallback>{initials(peer.name)}</AvatarFallback>
			</Avatar>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate font-medium">{peer.name}</span>
				<span className="truncate font-mono text-xs text-muted-foreground">
					{peer.username ? `@${peer.username}` : connectionRelationship(connection, organizationName)}
				</span>
			</span>
			{peer.username ? (
				<span className="shrink-0 text-xs text-muted-foreground">
					{connection.connectionId ? "Direct" : organizationName ? `Via ${organizationName}` : "Via org"}
				</span>
			) : null}
		</button>
	);
}
