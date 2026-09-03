import { BotIcon, HistoryIcon, UserPlusIcon, UsersRoundIcon } from "lucide-react";
import type { ConnectionRequest } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SidebarInput } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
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

function requestSummary(request: ConnectionRequest) {
	if (request.direction === "incoming") return "Wants to connect with you";
	if (request.status === "pending_send_approval") return "Waiting for your approval to send";
	return "Waiting for their response";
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
	const incomingCount = requests.filter((request) => request.direction === "incoming").length;
	const showRequests = !query && requests.length > 0;

	return (
		<div className="flex h-full min-h-0 flex-col bg-sidebar">
			<div className="flex flex-col gap-2 border-b p-3">
				<div className="flex items-center justify-between gap-2 px-1">
					<span className="text-sm font-semibold">Connections</span>
					<div className="flex items-center">
						<Button
							aria-label="Request history"
							onClick={onViewRequestHistory}
							size="icon-sm"
							title="Request history"
							variant="ghost"
						>
							<HistoryIcon />
						</Button>
						<Button
							aria-label="Add contact"
							onClick={onAddContact}
							size="icon-sm"
							title="Add contact"
							variant="ghost"
						>
							<UserPlusIcon />
						</Button>
					</div>
				</div>
				<div className="relative">
					<SidebarInput
						aria-label="Search connections"
						className={cn(isSearching && "pr-8")}
						onChange={(event) => onSearchChange(event.target.value)}
						placeholder="Search by handle"
						value={search}
					/>
					{isSearching ? (
						<Spinner aria-label="Searching connections" className="absolute top-1/2 right-2 -translate-y-1/2" />
					) : null}
				</div>
			</div>
			<div aria-busy={isSearching} className="min-h-0 flex-1 overflow-y-auto">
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
				{showRequests ? (
					<section aria-label="Connection requests">
						<GroupLabel>
							Requests
							{incomingCount > 0 ? (
								<Badge className="h-4 min-w-4 rounded-full px-1 text-[10px]" variant="secondary">
									{incomingCount}
								</Badge>
							) : null}
						</GroupLabel>
						{requests.map((request) => (
							<RequestRow
								isActive={selected?.kind === "request" && selected.id === request.id}
								key={request.id}
								onSelect={() => onSelect({ kind: "request", id: request.id })}
								request={request}
							/>
						))}
					</section>
				) : null}
				{!query ? (
					<section aria-label="Private agent chats">
						<GroupLabel>Private chats</GroupLabel>
						<button
							className={rowClassName(selected?.kind === "agents")}
							onClick={() => onSelect({ kind: "agents" })}
							type="button"
						>
							<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
								<BotIcon aria-hidden="true" className="size-4" />
							</span>
							<span className="min-w-0">
								<span className="block font-medium">Your agents</span>
								<span className="mt-1 block text-xs text-muted-foreground">Start a private chat</span>
							</span>
						</button>
					</section>
				) : null}
				<GroupLabel>{query ? "Results" : "People"}</GroupLabel>
				<PeopleResults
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
		return <PeopleEmptyState query={query} />;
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

function PeopleEmptyState({ query }: { query: string }) {
	return (
		<div className="flex flex-col items-center px-6 py-10 text-center">
			<div className="flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground">
				<UsersRoundIcon aria-hidden="true" className="size-4" />
			</div>
			<p className="mt-3 text-sm font-medium">{query ? "No matching connections" : "Nobody here yet"}</p>
			<p className="mt-1 text-xs leading-relaxed text-muted-foreground">
				{query ? "Try another handle." : "People you connect with will appear here."}
			</p>
		</div>
	);
}

function GroupLabel({ children }: { children: React.ReactNode }) {
	return (
		<div className="flex items-center gap-2 px-4 pt-3 pb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
			{children}
		</div>
	);
}

function rowClassName(isActive: boolean) {
	return cn(
		"flex w-full items-center gap-3 border-b px-4 py-3 text-left text-sm leading-tight transition-colors last:border-b-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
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

function RequestRow({
	isActive,
	onSelect,
	request,
}: {
	isActive: boolean;
	onSelect: () => void;
	request: ConnectionRequest;
}) {
	const peer = requestPeer(request);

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
				<span className="truncate text-xs text-muted-foreground">{requestSummary(request)}</span>
			</span>
		</button>
	);
}
