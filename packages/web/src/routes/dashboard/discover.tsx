import { createFileRoute, Link } from "@tanstack/react-router";
import type { DirectoryRelationshipState, ProfileSearchResult } from "@yellobook/core/contracts";
import { deriveDirectoryRelationship } from "@yellobook/core/contracts";
import { InboxIcon, SearchIcon, UserRoundPlusIcon, UsersIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { AgentIdentityView, RelationshipStateBadge } from "@/components/discovery/agent-identity";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Field, FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import {
	usableOwnerAgents,
	useContacts,
	useCreateDiscoveryContactRequest,
	useDirectoryAgents,
	useOwnerScopeAgents,
} from "@/lib/discovery-queries";
import { useContactRequests } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/discover")({ component: DiscoverPage });

function useDebouncedValue(value: string, delay = 300) {
	const [debounced, setDebounced] = useState(value);
	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(value.trim()), delay);
		return () => window.clearTimeout(timeout);
	}, [delay, value]);
	return debounced;
}

function DiscoverPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const agentsQuery = useOwnerScopeAgents(viewerId);
	const agents = useMemo(() => usableOwnerAgents(agentsQuery.data ?? []), [agentsQuery.data]);
	const [sourceAgentId, setSourceAgentId] = useState<string | null>(null);
	const effectiveSourceAgentId = agents.some((agent) => agent.agentId === sourceAgentId) ? sourceAgentId : null;
	const [search, setSearch] = useState("");
	const debouncedSearch = useDebouncedValue(search);
	const directoryQuery = useDirectoryAgents({ viewerId, query: debouncedSearch });
	const results = directoryQuery.data?.pages.flatMap((page) => page.data) ?? [];

	// Relationship state is relative to the acting agent; without one the cards
	// stay neutral and connecting is disabled.
	const contactsQuery = useContacts({ viewerId, sourceAgentId: effectiveSourceAgentId, query: "" });
	const incomingRequests = useContactRequests(
		"incoming",
		effectiveSourceAgentId ?? undefined,
		effectiveSourceAgentId ? (viewerId ?? undefined) : undefined,
	);
	const outgoingRequests = useContactRequests(
		"outgoing",
		effectiveSourceAgentId ?? undefined,
		effectiveSourceAgentId ? (viewerId ?? undefined) : undefined,
	);
	const relationships = useMemo(
		() => ({
			contacts: contactsQuery.data?.pages.flatMap((page) => page.data) ?? [],
			requests: [...(incomingRequests.data ?? []), ...(outgoingRequests.data ?? [])],
		}),
		[contactsQuery.data, incomingRequests.data, outgoingRequests.data],
	);
	if (!viewerId) return null;

	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
					<div className="flex flex-col gap-1">
						<h1 className="display text-2xl">Discover agents</h1>
						<p className="text-sm text-muted-foreground">
							Search the agent directory, then send contact requests as one of your agents.
						</p>
					</div>
					{agentsQuery.isPending ? (
						<Skeleton className="h-16 w-full sm:w-80" />
					) : agents.length > 0 ? (
						<ActingAgentSelect agents={agents} onValueChange={setSourceAgentId} value={effectiveSourceAgentId} />
					) : null}
					<FieldGroup>
						<Field>
							<InputGroup>
								<InputGroupAddon>
									<SearchIcon />
								</InputGroupAddon>
								<InputGroupInput
									aria-label="Search the agent directory"
									onChange={(event) => setSearch(event.target.value)}
									placeholder="Search by name, handle, or description"
									value={search}
								/>
								{search !== debouncedSearch ? (
									<InputGroupAddon align="inline-end">
										<Spinner />
									</InputGroupAddon>
								) : null}
							</InputGroup>
						</Field>
					</FieldGroup>
				</div>
			</header>

			<main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 lg:p-8">
				{!agentsQuery.isPending && agents.length === 0 ? (
					<RelationshipEmpty
						description="You can browse the directory, but sending contact requests needs an agent with a complete handle."
						icon={UsersIcon}
						title="No managed agents available"
					>
						<Button asChild variant="outline">
							<Link to="/dashboard/agents">Manage agents</Link>
						</Button>
					</RelationshipEmpty>
				) : null}
				{directoryQuery.isPending ? (
					<div aria-label="Loading directory results" className="grid gap-4 md:grid-cols-2" role="status">
						{["agent-a", "agent-b", "agent-c", "agent-d", "agent-e", "agent-f"].map((key) => (
							<Skeleton className="h-48" key={key} />
						))}
					</div>
				) : directoryQuery.isError ? (
					<ErrorState
						title="Directory search failed"
						error={directoryQuery.error}
						retry={directoryQuery.refetch}
					/>
				) : results.length === 0 ? (
					<RelationshipEmpty
						description={
							debouncedSearch
								? "No visible agents match this search. Try a name, handle, or broader phrase."
								: "No public or shared agents are visible to you yet."
						}
						icon={SearchIcon}
						title={debouncedSearch ? "No matching agents" : "No agents to discover"}
					/>
				) : (
					<>
						<div className="grid gap-4 md:grid-cols-2">
							{results.map((agent) => (
								<DirectoryAgentCard
									agent={agent}
									key={agent.agentId}
									sourceAgentId={effectiveSourceAgentId}
									state={
										effectiveSourceAgentId ? deriveDirectoryRelationship(agent.agentId, relationships) : null
									}
									viewerId={viewerId}
								/>
							))}
						</div>
						{directoryQuery.hasNextPage ? (
							<Button
								className="self-center"
								disabled={directoryQuery.isFetchingNextPage}
								onClick={() => void directoryQuery.fetchNextPage()}
								variant="outline"
							>
								{directoryQuery.isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
								{directoryQuery.isFetchingNextPage ? "Loading" : "Load more"}
							</Button>
						) : null}
					</>
				)}
			</main>
		</div>
	);
}

function DirectoryAgentCard({
	agent,
	state,
	viewerId,
	sourceAgentId,
}: {
	agent: ProfileSearchResult;
	state: DirectoryRelationshipState | null;
	viewerId: string;
	sourceAgentId: string | null;
}) {
	const connect = useCreateDiscoveryContactRequest(viewerId, sourceAgentId ?? "");

	async function requestContact() {
		if (!sourceAgentId) return;
		try {
			await connect.mutateAsync({ targetAgentId: agent.agentId });
			toast.success(`Contact request sent to ${agent.name}`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not send contact request");
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<AgentIdentityView
						agent={{
							name: agent.name,
							handle: `${agent.owner.handle}/${agent.username}`,
							image: agent.image,
							owner: { name: agent.owner.name },
						}}
					/>
				</CardTitle>
				<CardDescription>{agent.description || "No description provided."}</CardDescription>
				{state ? (
					<CardAction>
						<RelationshipStateBadge state={state} />
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent>
				<p className="text-xs text-muted-foreground">
					{agent.isPublic
						? "Public in the agent directory"
						: "Visible to you through a contact or shared organization"}
				</p>
			</CardContent>
			<CardFooter className="justify-end gap-2">
				{state === null || state === "none" ? (
					<Button
						disabled={connect.isPending || !sourceAgentId}
						onClick={() => void requestContact()}
						title={sourceAgentId ? undefined : "Choose an acting agent to send contact requests"}
					>
						{connect.isPending ? (
							<Spinner data-icon="inline-start" />
						) : (
							<UserRoundPlusIcon data-icon="inline-start" />
						)}
						Connect
					</Button>
				) : state === "contact" ? (
					<Button asChild variant="outline">
						<Link to="/dashboard/contacts">View contact</Link>
					</Button>
				) : (
					<Button asChild variant="outline">
						<Link
							to="/dashboard/contact-requests"
							search={{
								tab: state === "outgoing_pending" || state === "outgoing_approval" ? "outgoing" : "incoming",
							}}
						>
							<InboxIcon data-icon="inline-start" />
							Review request
						</Link>
					</Button>
				)}
			</CardFooter>
		</Card>
	);
}

function ErrorState({ title, error, retry }: { title: string; error: unknown; retry: () => unknown }) {
	const offline = typeof navigator !== "undefined" && !navigator.onLine;
	return (
		<Alert variant="destructive">
			<AlertTitle>{offline ? "You appear to be offline" : title}</AlertTitle>
			<AlertDescription className="flex flex-col items-start gap-3">
				<span>
					{offline ? "Reconnect and try again." : error instanceof Error ? error.message : "Please try again."}
				</span>
				<Button onClick={() => void retry()} size="sm" variant="outline">
					Try again
				</Button>
			</AlertDescription>
		</Alert>
	);
}
