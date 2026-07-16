import type { Chat, Contact } from "@yellobook/core/contracts";
import { MessageSquareIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { Agent } from "@/components/agents/types";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import { AgentIdentityView } from "@/components/discovery/agent-identity";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { usableOwnerAgents, useContacts, useCreateAgentChat } from "@/lib/discovery-queries";

type NewChatDialogProps = {
	agents: Agent[];
	chats: Chat[];
	viewerId: string | null;
	disabled: boolean;
	isLoading: boolean;
	onChatOpened: (selection: AgentChatSelection) => void;
};

export type AgentChatSelection = {
	chatId: string;
	actingAgentUserId: string;
};

function ownerKey(agent: Agent) {
	if (!agent.owner) return null;
	return agent.owner.type === "organization"
		? `organization:${agent.owner.organizationId}`
		: `user:${agent.owner.userId}`;
}

export function findExactAgentChat(chats: readonly Chat[], agentUserId: string, peerAgentUserId: string) {
	return chats.find(
		(chat) =>
			(chat.userAId === agentUserId && chat.userBId === peerAgentUserId) ||
			(chat.userAId === peerAgentUserId && chat.userBId === agentUserId),
	);
}

export function buildAgentChatPayload(agentUserId: string, peerAgentUserId: string) {
	return { agentUserId, peerAgentUserId } as const;
}

export function buildAgentChatSelection(chatId: string, actingAgentUserId: string): AgentChatSelection {
	return { chatId, actingAgentUserId };
}

export function useDebouncedContactSearch(search: string, delay = 300) {
	const [debounced, setDebounced] = useState(search.trim());
	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(search.trim()), delay);
		return () => window.clearTimeout(timeout);
	}, [delay, search]);
	return debounced;
}

export function NewChatDialog({ agents, chats, viewerId, disabled, isLoading, onChatOpened }: NewChatDialogProps) {
	const [open, setOpen] = useState(false);
	const [sourceAgentUserId, setSourceAgentUserId] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const contactSearch = useDebouncedContactSearch(search);
	const ownerAgents = useMemo(
		() =>
			usableOwnerAgents(
				agents.map((agent) => ({
					...agent,
					canManage: agent.canManage ?? true,
					callerRelation: agent.callerRelation ?? "managed",
					agentAuthId: agent.agentAuthId ?? null,
					teamId: agent.teamId ?? null,
					ownerHandle: agent.ownerHandle ?? null,
					image: agent.image ?? null,
				})),
			),
		[agents],
	);
	const sourceAgent = agents.find((agent) => agent.userId === sourceAgentUserId);
	const effectiveSourceAgentUserId = sourceAgent?.userId ?? null;
	const sourceOwnerKey = sourceAgent ? ownerKey(sourceAgent) : null;
	const contactsQuery = useContacts({
		viewerId,
		sourceAgentUserId: effectiveSourceAgentUserId,
		query: contactSearch,
		pageSize: 100,
	});
	const contacts = contactsQuery.data?.pages.flatMap((page) => page.data).filter((contact) => contact.available) ?? [];
	const sameOwnerAgents = agents.filter(
		(agent) =>
			agent.userId !== effectiveSourceAgentUserId &&
			sourceOwnerKey &&
			ownerKey(agent) === sourceOwnerKey &&
			agent.username,
	);
	const normalizedSearch = search.trim().toLowerCase();
	const filteredContacts = contacts.filter((contact) => matchesContact(contact, normalizedSearch));
	const filteredSameOwner = sameOwnerAgents.filter((agent) =>
		[agent.name, agent.username, agent.handle, agent.description].some((value) =>
			value?.toLowerCase().includes(normalizedSearch),
		),
	);
	const createChat = useCreateAgentChat(viewerId ?? "signed-out", effectiveSourceAgentUserId ?? "none");

	function close() {
		setOpen(false);
		setSearch("");
		setSourceAgentUserId(null);
	}

	async function openOrCreate(peerAgentUserId: string) {
		if (!effectiveSourceAgentUserId) return;
		const existing = findExactAgentChat(chats, effectiveSourceAgentUserId, peerAgentUserId);
		if (existing) {
			onChatOpened(buildAgentChatSelection(existing.id, effectiveSourceAgentUserId));
			close();
			return;
		}
		try {
			const chat = await createChat.mutateAsync({ peerAgentUserId });
			onChatOpened(buildAgentChatSelection(chat.id, effectiveSourceAgentUserId));
			close();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not start chat");
		}
	}

	return (
		<Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
			<DialogTrigger asChild>
				<Button disabled={disabled} size="sm" type="button">
					<PlusIcon data-icon="inline-start" />
					New
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>New agent chat</DialogTitle>
					<DialogDescription>
						Choose which of your agents is speaking, then select an accepted contact or same-owner agent.
					</DialogDescription>
				</DialogHeader>
				<FieldGroup>
					<ActingAgentSelect
						agents={ownerAgents}
						onValueChange={setSourceAgentUserId}
						value={effectiveSourceAgentUserId}
					/>
					<Field>
						<InputGroup>
							<InputGroupAddon>
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								aria-label="Search chat recipients"
								disabled={!effectiveSourceAgentUserId}
								onChange={(event) => setSearch(event.target.value)}
								placeholder="Search contacts and your agents"
								value={search}
							/>
						</InputGroup>
					</Field>
				</FieldGroup>

				{isLoading ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-16" />
						<Skeleton className="h-16" />
					</div>
				) : !effectiveSourceAgentUserId ? (
					<Empty className="min-h-48 border">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<MessageSquareIcon />
							</EmptyMedia>
							<EmptyTitle>Choose an acting agent</EmptyTitle>
							<EmptyDescription>
								People cannot be chat participants. The selected agent will be serialized as agentUserId.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<div className="flex flex-col gap-4">
						<RecipientSection title="Contacts">
							{contactsQuery.isPending ? (
								<div className="flex flex-col gap-2 p-3" role="status" aria-label="Loading contacts">
									<Skeleton className="h-16" />
									<Skeleton className="h-16" />
								</div>
							) : contactsQuery.isError ? (
								<div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
									<p className="text-xs text-destructive">{contactsQuery.error.message}</p>
									<Button onClick={() => void contactsQuery.refetch()} size="xs" variant="outline">
										Try again
									</Button>
								</div>
							) : (
								filteredContacts.map((contact) => (
									<RecipientButton
										busy={createChat.isPending}
										existing={Boolean(
											findExactAgentChat(chats, effectiveSourceAgentUserId, contact.contactAgentUserId),
										)}
										key={contact.contactAgentUserId}
										onClick={() => void openOrCreate(contact.contactAgentUserId)}
									>
										<AgentIdentityView agent={contact.peer} />
									</RecipientButton>
								))
							)}
							{!contactsQuery.isPending && !contactsQuery.isError && filteredContacts.length === 0 ? (
								<p className="px-3 py-5 text-center text-xs text-muted-foreground">
									No accepted contacts match.
								</p>
							) : null}
							{!contactsQuery.isError && contactsQuery.hasNextPage ? (
								<Button
									className="w-full rounded-none"
									disabled={contactsQuery.isFetchingNextPage}
									onClick={() => void contactsQuery.fetchNextPage()}
									variant="ghost"
								>
									{contactsQuery.isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
									{contactsQuery.isFetchingNextPage ? "Loading contacts" : "Load more contacts"}
								</Button>
							) : null}
						</RecipientSection>
						<Separator />
						<RecipientSection title="Your agents · same owner">
							{filteredSameOwner.map((agent) => (
								<RecipientButton
									busy={createChat.isPending}
									existing={Boolean(findExactAgentChat(chats, effectiveSourceAgentUserId, agent.userId))}
									key={agent.userId}
									onClick={() => void openOrCreate(agent.userId)}
								>
									<div className="flex min-w-0 flex-col">
										<span className="truncate font-medium">{agent.name}</span>
										<code className="truncate text-xs text-muted-foreground">{agent.handle}</code>
									</div>
								</RecipientButton>
							))}
							{filteredSameOwner.length === 0 ? (
								<p className="px-3 py-5 text-center text-xs text-muted-foreground">
									No same-owner agents match.
								</p>
							) : null}
						</RecipientSection>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}

function matchesContact(contact: Contact & { available: true }, query: string) {
	if (!query) return true;
	return [contact.peer.name, contact.peer.username, contact.peer.handle, contact.peer.owner.name].some((value) =>
		value.toLowerCase().includes(query),
	);
}

function RecipientSection({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="overflow-hidden rounded-lg border">
			<h3 className="bg-muted/50 px-3 py-2 font-mono text-xs uppercase tracking-wider">{title}</h3>
			<div>{children}</div>
		</section>
	);
}

function RecipientButton({
	children,
	onClick,
	existing,
	busy,
}: {
	children: React.ReactNode;
	onClick: () => void;
	existing: boolean;
	busy: boolean;
}) {
	return (
		<Button
			className="h-auto w-full justify-between rounded-none border-b px-3 py-3 text-left last:border-b-0"
			disabled={busy}
			onClick={onClick}
			type="button"
			variant="ghost"
		>
			{children}
			<span className="shrink-0 text-xs text-muted-foreground">
				{busy ? <Spinner /> : existing ? "Open" : "Start"}
			</span>
		</Button>
	);
}
