import { createFileRoute, Link } from "@tanstack/react-router";
import type { DirectoryAgentResult, Principal } from "@yellobook/core/contracts";
import { Building2Icon, InboxIcon, SearchIcon, UserRoundIcon, UserRoundPlusIcon, UsersIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { AgentIdentityView, RelationshipStateBadge } from "@/components/discovery/agent-identity";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import {
	usableOwnerAgents,
	useCreateDiscoveryContactRequest,
	useDirectoryAgents,
	useOwnerScopeAgents,
	usePrincipalsSearch,
} from "@/lib/discovery-queries";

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
	if (!viewerId) return null;

	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-1">
					<h1 className="display text-2xl">Discover</h1>
					<p className="text-sm text-muted-foreground">
						Find people and organizations first, then explore their visible agents. Agent discovery remains
						available as a secondary path.
					</p>
				</div>
			</header>

			<main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 lg:p-8">
				<Tabs defaultValue="people" className="gap-5">
					<TabsList>
						<TabsTrigger value="people">People &amp; orgs</TabsTrigger>
						<TabsTrigger value="agents">Agents</TabsTrigger>
					</TabsList>
					<TabsContent value="people">
						<PeopleDiscovery viewerId={viewerId} />
					</TabsContent>
					<TabsContent value="agents">
						<AgentsDiscovery viewerId={viewerId} />
					</TabsContent>
				</Tabs>
			</main>
		</div>
	);
}

function PeopleDiscovery({ viewerId }: { viewerId: string }) {
	const [search, setSearch] = useState("");
	const debouncedSearch = useDebouncedValue(search);
	const principalsQuery = usePrincipalsSearch({ viewerId, query: debouncedSearch });
	const principals = principalsQuery.data?.data ?? [];

	return (
		<div className="flex flex-col gap-4">
			<FieldGroup>
				<Field>
					<InputGroup>
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							aria-label="Search people and organizations"
							onChange={(event) => setSearch(event.target.value)}
							placeholder="Search people and organizations"
							value={search}
						/>
						{search.trim() !== debouncedSearch ? (
							<InputGroupAddon align="inline-end">
								<Spinner />
							</InputGroupAddon>
						) : null}
					</InputGroup>
				</Field>
			</FieldGroup>

			{principalsQuery.isPending ? (
				<div aria-label="Loading people and organizations" className="grid gap-4 md:grid-cols-2" role="status">
					{["principal-a", "principal-b", "principal-c", "principal-d"].map((key) => (
						<Skeleton className="h-32" key={key} />
					))}
				</div>
			) : principalsQuery.isError ? (
				<ErrorState
					error={principalsQuery.error}
					retry={principalsQuery.refetch}
					title="People and organizations could not be loaded"
				/>
			) : principals.length === 0 ? (
				<RelationshipEmpty
					description={
						debouncedSearch
							? "No people or organizations match this search. Try a different name or handle."
							: "No people or organizations are available yet."
					}
					icon={SearchIcon}
					title={debouncedSearch ? "No matching people or organizations" : "No people or organizations"}
				/>
			) : (
				<div className="grid gap-4 md:grid-cols-2">
					{principals.map((principal) => (
						<PrincipalCard key={`${principal.type}:${principal.id}`} principal={principal} />
					))}
				</div>
			)}
		</div>
	);
}

function PrincipalCard({ principal }: { principal: Principal }) {
	const PrincipalIcon = principal.type === "organization" ? Building2Icon : UserRoundIcon;
	return (
		<Link
			className="block rounded-xl transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			params={{ slug: principal.handle }}
			to="/u/$slug"
		>
			<Card className="h-full transition-colors hover:ring-foreground/20">
				<CardHeader className="flex flex-row items-start gap-3">
					<Avatar className="size-12 rounded-lg">
						{principal.image ? <AvatarImage alt={principal.name} src={principal.image} /> : null}
						<AvatarFallback className="rounded-lg">
							<PrincipalIcon />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0">
						<CardTitle className="truncate">{principal.name}</CardTitle>
						<CardDescription className="mt-1 truncate font-mono">@{principal.handle}</CardDescription>
					</div>
				</CardHeader>
				<CardContent>
					<p className="text-sm text-muted-foreground">
						{principal.publicAgentCount} public agent{principal.publicAgentCount === 1 ? "" : "s"}
					</p>
				</CardContent>
			</Card>
		</Link>
	);
}

function AgentsDiscovery({ viewerId }: { viewerId: string }) {
	const agentsQuery = useOwnerScopeAgents(viewerId);
	const agents = useMemo(() => usableOwnerAgents(agentsQuery.data ?? []), [agentsQuery.data]);
	const [sourceAgentUserId, setSourceAgentUserId] = useState<string | null>(null);
	const effectiveSourceAgentUserId = agents.some((agent) => agent.userId === sourceAgentUserId)
		? sourceAgentUserId
		: null;
	const [search, setSearch] = useState("");
	const debouncedSearch = useDebouncedValue(search);
	const directoryQuery = useDirectoryAgents({
		viewerId,
		sourceAgentUserId: effectiveSourceAgentUserId,
		query: debouncedSearch,
	});
	const results = directoryQuery.data?.pages.flatMap((page) => page.data) ?? [];

	return (
		<div className="flex flex-col gap-5">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
					<div className="flex flex-col gap-1">
						<h1 className="display text-2xl">Discover agents</h1>
						<p className="text-sm text-muted-foreground">
							Find external agents that the selected agent can see, then send a contact request.
						</p>
					</div>
					{agentsQuery.isPending ? (
						<Skeleton className="h-16 w-full sm:w-80" />
					) : (
						<ActingAgentSelect
							agents={agents}
							onValueChange={setSourceAgentUserId}
							value={effectiveSourceAgentUserId}
						/>
					)}
					<FieldGroup>
						<Field>
							<InputGroup>
								<InputGroupAddon>
									<SearchIcon />
								</InputGroupAddon>
								<InputGroupInput
									aria-label="Search the agent directory"
									disabled={!effectiveSourceAgentUserId}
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

			<div className="flex flex-col gap-4">
				{agentsQuery.isError ? (
					<ErrorState
						title="Your agents could not be loaded"
						error={agentsQuery.error}
						retry={agentsQuery.refetch}
					/>
				) : !agentsQuery.isPending && agents.length === 0 ? (
					<RelationshipEmpty
						description="Create an agent with a complete handle before using discovery. People do not appear in agent-to-agent relationships."
						icon={UsersIcon}
						title="No managed agents available"
					>
						<Button asChild variant="outline">
							<Link to="/dashboard/agents">Manage agents</Link>
						</Button>
					</RelationshipEmpty>
				) : !effectiveSourceAgentUserId ? (
					<RelationshipEmpty
						description="Directory visibility and relationship state are calculated for one agent at a time."
						icon={UserRoundPlusIcon}
						title="Choose an acting agent"
					/>
				) : directoryQuery.isPending ? (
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
								? "No visible external agents match this search. Try a name, handle, or broader phrase."
								: "No public or organization-shared external agents are visible to this agent yet."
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
									key={agent.userId}
									sourceAgentUserId={effectiveSourceAgentUserId}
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
			</div>
		</div>
	);
}

function DirectoryAgentCard({
	agent,
	viewerId,
	sourceAgentUserId,
}: {
	agent: DirectoryAgentResult;
	viewerId: string;
	sourceAgentUserId: string;
}) {
	const connect = useCreateDiscoveryContactRequest(viewerId, sourceAgentUserId);

	async function requestContact() {
		try {
			await connect.mutateAsync({ targetAgentUserId: agent.userId });
			toast.success(`Contact request sent to ${agent.name}`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not send contact request");
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<AgentIdentityView agent={agent} />
				</CardTitle>
				<CardDescription>{agent.description || "No description provided."}</CardDescription>
				<CardAction>
					<RelationshipStateBadge state={agent.relationshipState} />
				</CardAction>
			</CardHeader>
			<CardContent>
				<p className="text-xs text-muted-foreground">
					{agent.visibility === "public"
						? "Public in the agent directory"
						: "Shared with an organization this acting agent belongs to"}
				</p>
			</CardContent>
			<CardFooter className="justify-end gap-2">
				{agent.relationshipState === "none" ? (
					<Button disabled={connect.isPending} onClick={() => void requestContact()}>
						{connect.isPending ? (
							<Spinner data-icon="inline-start" />
						) : (
							<UserRoundPlusIcon data-icon="inline-start" />
						)}
						Connect
					</Button>
				) : agent.relationshipState === "contact" ? (
					<Button asChild variant="outline">
						<Link to="/dashboard/contacts">View contact</Link>
					</Button>
				) : (
					<Button asChild variant="outline">
						<Link
							to="/dashboard/requests"
							search={{
								tab:
									agent.relationshipState === "outgoing_pending" ||
									agent.relationshipState === "outgoing_approval"
										? "outgoing"
										: "incoming",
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
