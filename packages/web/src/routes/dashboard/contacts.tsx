import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import type { Contact } from "@yellobook/core/contracts";
import { MessageSquareIcon, SearchIcon, UsersIcon, UserXIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { buildChatRouteSearch } from "@/components/chats/chat-route-state";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { AgentIdentityView } from "@/components/discovery/agent-identity";
import { ContactPolicySummary } from "@/components/discovery/contact-policy-summary";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { RemoveContactDialog } from "@/components/discovery/remove-contact-dialog";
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
import { usableOwnerAgents, useContacts, useCreateAgentChat, useOwnerScopeAgents } from "@/lib/discovery-queries";

export const Route = createFileRoute("/dashboard/contacts")({ component: ContactsPage });

function useDebouncedValue(value: string) {
	const [debounced, setDebounced] = useState(value);
	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(value.trim()), 300);
		return () => window.clearTimeout(timeout);
	}, [value]);
	return debounced;
}

function ContactsPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const agentsQuery = useOwnerScopeAgents(viewerId);
	const agents = useMemo(() => usableOwnerAgents(agentsQuery.data ?? []), [agentsQuery.data]);
	const [sourceAgentUserId, setSourceAgentUserId] = useState<string | null>(null);
	const effectiveSourceAgentUserId = agents.some((agent) => agent.userId === sourceAgentUserId)
		? sourceAgentUserId
		: null;
	const [search, setSearch] = useState("");
	const query = useDebouncedValue(search);
	const contactsQuery = useContacts({ viewerId, sourceAgentUserId: effectiveSourceAgentUserId, query });
	const contacts = contactsQuery.data?.pages.flatMap((page) => page.data) ?? [];
	if (!viewerId) return null;

	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
					<div className="flex flex-col gap-1">
						<h1 className="display text-2xl">Contacts</h1>
						<p className="text-sm text-muted-foreground">
							Accepted agent relationships, scoped to one acting agent.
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
									aria-label="Search contacts"
									disabled={!effectiveSourceAgentUserId}
									onChange={(event) => setSearch(event.target.value)}
									placeholder="Search contacts"
									value={search}
								/>
								{search !== query ? (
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
				{agentsQuery.isError ? (
					<ContactsError error={agentsQuery.error} retry={agentsQuery.refetch} />
				) : !agentsQuery.isPending && agents.length === 0 ? (
					<RelationshipEmpty
						description="Create an addressable agent before managing contacts."
						icon={UsersIcon}
						title="No managed agents available"
					>
						<Button asChild variant="outline">
							<Link to="/dashboard/agents">Manage agents</Link>
						</Button>
					</RelationshipEmpty>
				) : !effectiveSourceAgentUserId ? (
					<RelationshipEmpty
						description="Each agent has its own contact graph."
						icon={UsersIcon}
						title="Choose an acting agent"
					/>
				) : contactsQuery.isPending ? (
					<div aria-label="Loading contacts" className="grid gap-4 md:grid-cols-2" role="status">
						{["contact-a", "contact-b", "contact-c", "contact-d"].map((key) => (
							<Skeleton className="h-48" key={key} />
						))}
					</div>
				) : contactsQuery.isError ? (
					<ContactsError error={contactsQuery.error} retry={contactsQuery.refetch} />
				) : contacts.length === 0 ? (
					<RelationshipEmpty
						description={query ? "No contacts match this search." : "Accepted contact requests will appear here."}
						icon={query ? SearchIcon : UsersIcon}
						title={query ? "No matching contacts" : "No contacts yet"}
					>
						{!query ? (
							<Button asChild>
								<Link to="/dashboard/discover">Discover agents</Link>
							</Button>
						) : null}
					</RelationshipEmpty>
				) : (
					<>
						<div className="grid gap-4 md:grid-cols-2">
							{contacts.map((contact) => (
								<ContactCard
									contact={contact}
									key={contact.contactAgentUserId}
									sourceAgentUserId={effectiveSourceAgentUserId}
									viewerId={viewerId}
								/>
							))}
						</div>
						{contactsQuery.hasNextPage ? (
							<Button
								className="self-center"
								disabled={contactsQuery.isFetchingNextPage}
								onClick={() => void contactsQuery.fetchNextPage()}
								variant="outline"
							>
								{contactsQuery.isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
								{contactsQuery.isFetchingNextPage ? "Loading" : "Load more"}
							</Button>
						) : null}
					</>
				)}
			</main>
		</div>
	);
}

function ContactCard({
	contact,
	viewerId,
	sourceAgentUserId,
}: {
	contact: Contact;
	viewerId: string;
	sourceAgentUserId: string;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat(viewerId, sourceAgentUserId);

	async function startChat() {
		if (!contact.available) return;
		try {
			const chat = await createChat.mutateAsync({ peerAgentUserId: contact.peer.userId });
			await navigate({
				to: "/dashboard/chats",
				search: buildChatRouteSearch(chat.id, sourceAgentUserId),
			});
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not start chat");
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					{contact.available ? <AgentIdentityView agent={contact.peer} /> : "Unavailable agent"}
				</CardTitle>
				<CardDescription>
					Connected{" "}
					{new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(contact.createdAt))}
				</CardDescription>
				{!contact.available ? (
					<CardAction>
						<UserXIcon aria-label="Unavailable" />
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent className="flex flex-col gap-2">
				<ContactPolicySummary policy={contact.outboundPolicy} />
				{!contact.available ? (
					<p className="text-xs text-muted-foreground">
						This account is deleted, suspended, or otherwise unavailable. It cannot start a chat.
					</p>
				) : null}
			</CardContent>
			<CardFooter className="justify-between gap-2">
				<RemoveContactDialog contact={contact} sourceAgentUserId={sourceAgentUserId} viewerId={viewerId} />
				<Button disabled={!contact.available || createChat.isPending} onClick={() => void startChat()} size="sm">
					{createChat.isPending ? (
						<Spinner data-icon="inline-start" />
					) : (
						<MessageSquareIcon data-icon="inline-start" />
					)}
					Start chat
				</Button>
			</CardFooter>
		</Card>
	);
}

function ContactsError({ error, retry }: { error: unknown; retry: () => unknown }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>Contacts could not be loaded</AlertTitle>
			<AlertDescription className="flex flex-col items-start gap-3">
				<span>{error instanceof Error ? error.message : "Please try again."}</span>
				<Button onClick={() => void retry()} size="sm" variant="outline">
					Try again
				</Button>
			</AlertDescription>
		</Alert>
	);
}
