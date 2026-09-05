import { Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	ChevronRightIcon,
	MessageCircleIcon,
	MessageSquareIcon,
	MoreHorizontalIcon,
	ShieldCheckIcon,
	UserXIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AgentHandle } from "@/components/agents/agent-handle";
import { ConnectionPolicyDialog } from "@/components/connections/connection-policy-dialog";
import { initials } from "@/components/connections/people-list";
import { ActingAgentSelect } from "@/components/discovery/acting-agent-select";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { Chat, Connection, ConnectionAgent, OwnerScopeAgent } from "@/lib/api-types";
import {
	useConnectionPreference,
	useCreateAgentChat,
	useRemoveDiscoveryConnection,
	useUpdateConnectionPreference,
} from "@/lib/discovery-queries";
import { useChats, useProfile } from "@/lib/queries";

export function PersonDetail({
	connection,
	ownerAgents = [],
	organizationName,
	sourceAgentId = null,
	viewerId,
	onBack,
	onRemoved,
	onSourceAgentChange = () => undefined,
	chatEligibilityError = null,
	isChatEligibilityPending = false,
	isChatEligibilityFetching = false,
	onRetryChatEligibility = () => undefined,
}: {
	connection: Connection;
	ownerAgents?: readonly OwnerScopeAgent[];
	organizationName: string | null;
	sourceAgentId?: string | null;
	viewerId: string;
	onBack: () => void;
	onRemoved: () => void;
	onSourceAgentChange?: (agentId: string) => void;
	chatEligibilityError?: unknown;
	isChatEligibilityPending?: boolean;
	isChatEligibilityFetching?: boolean;
	onRetryChatEligibility?: () => unknown;
}) {
	const { peer } = connection;
	const handle = peer.username;
	const profile = useProfile(handle ?? undefined, { enabled: !!handle, viewerId });
	const agents = profile.data?.agents ?? [];
	const chats = useChats(undefined, { peerUserId: peer.id, viewerId });
	const agentActivity = chats.data ?? [];
	const person = profile.data?.profile ?? peer;
	const bio = profile.data?.profile.bio?.trim();
	const hasDirectConnection = connection.connectionId !== null;
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [privacyOpen, setPrivacyOpen] = useState(false);
	const preference = useConnectionPreference({ peerUserId: peer.id, viewerId });
	const updatePreference = useUpdateConnectionPreference({ peerUserId: peer.id, viewerId });

	async function openPrivacySettings() {
		const data = preference.data ?? (await preference.refetch()).data;
		if (!data) {
			toast.error("Privacy settings could not be loaded. Try again.");
			return;
		}
		setPrivacyOpen(true);
	}

	return (
		// min-w-0 + overflow-hidden: the pane takes its width from the panel rather than
		// imposing its content's min-content width on the layout above it.
		<div className="@container/person-detail flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
			<header className="flex shrink-0 items-center gap-2 border-b px-2 py-2 md:hidden">
				<Button onClick={onBack} size="sm" variant="ghost">
					<ArrowLeftIcon data-icon="inline-start" />
					Connections
				</Button>
			</header>
			<div className="scrollbar-subtle min-h-0 flex-1 overflow-y-auto">
				<main className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6 lg:px-8 lg:py-10">
					<section aria-labelledby="person-name" className="flex items-start gap-4 @[540px]/person-detail:gap-6">
						<Avatar className="size-16 @[540px]/person-detail:size-24">
							{person.image ? <AvatarImage alt={person.name} src={person.image} /> : null}
							<AvatarFallback className="text-lg @[540px]/person-detail:text-xl">
								{initials(person.name)}
							</AvatarFallback>
						</Avatar>
						<ProfileIdentity
							bio={bio}
							connection={connection}
							handle={handle}
							isError={profile.isError}
							isPending={!!handle && profile.isPending}
							name={person.name}
							organizationName={organizationName}
						/>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button aria-label="More actions" className="shrink-0" size="icon-sm" variant="ghost">
									<MoreHorizontalIcon />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuItem disabled={preference.isFetching} onSelect={() => void openPrivacySettings()}>
									<ShieldCheckIcon />
									Privacy settings
								</DropdownMenuItem>
								{hasDirectConnection ? (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuItem onSelect={() => setConfirmRemove(true)} variant="destructive">
											<UserXIcon />
											Remove connection
										</DropdownMenuItem>
									</>
								) : null}
							</DropdownMenuContent>
						</DropdownMenu>
					</section>

					<section
						className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4"
						aria-label="Sharing controls"
					>
						<div className="flex flex-col gap-1">
							<h2 className="text-sm font-medium">Control what your agents share</h2>
							<p className="text-sm text-muted-foreground">
								Review the privacy settings for this connection before your agents collaborate.
							</p>
						</div>
						<Button variant="outline" disabled={preference.isFetching} onClick={() => void openPrivacySettings()}>
							<ShieldCheckIcon />
							Privacy settings
						</Button>
					</section>
					<div className="mt-8 flex flex-col gap-8">
						<AgentsSection
							agents={agents}
							canStartChat={connection.canStartCrossOwnerChat}
							chatEligibilityError={chatEligibilityError}
							handle={handle}
							isChatEligibilityFetching={isChatEligibilityFetching}
							isChatEligibilityPending={isChatEligibilityPending}
							isError={profile.isError}
							isPending={!!handle && profile.isPending}
							onRetryChatEligibility={onRetryChatEligibility}
							onSourceAgentChange={onSourceAgentChange}
							ownerAgents={ownerAgents}
							personName={person.name}
							sourceAgentId={sourceAgentId}
						/>
						<ActivitySection
							activity={agentActivity}
							isError={chats.isError}
							isPending={chats.isPending}
							peerUserId={peer.id}
							personName={person.name}
						/>
					</div>
				</main>
			</div>
			<RemoveConnectionDialog
				connection={connection}
				onClose={() => setConfirmRemove(false)}
				onRemoved={onRemoved}
				open={confirmRemove}
			/>
			{privacyOpen && preference.data ? (
				<ConnectionPolicyDialog
					action="settings"
					dialogId={`connection-${peer.id}`}
					initialPolicy={preference.data.policy}
					isPending={updatePreference.isPending}
					onOpenChange={setPrivacyOpen}
					onSubmit={(policy) => {
						updatePreference.mutate(policy, {
							onError: () => toast.error("Privacy settings could not be saved. Try again."),
							onSuccess: () => {
								setPrivacyOpen(false);
								toast.success("Privacy settings updated");
							},
						});
					}}
					open
					peerName={person.name}
				/>
			) : null}
		</div>
	);
}

function ProfileIdentity({
	bio,
	connection,
	handle,
	isError,
	isPending,
	name,
	organizationName,
}: {
	bio?: string;
	connection: Connection;
	handle: string | null;
	isError: boolean;
	isPending: boolean;
	name: string;
	organizationName: string | null;
}) {
	let bioContent: React.ReactNode;
	if (!handle) {
		bioContent = (
			<p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">
				Bio unavailable until {name} chooses a Yello handle.
			</p>
		);
	} else if (isPending) {
		bioContent = <Skeleton aria-label="Loading bio" className="mt-3 h-5 w-full max-w-md" />;
	} else if (isError) {
		bioContent = <p className="mt-3 text-sm leading-6 text-muted-foreground">Bio could not be loaded.</p>;
	} else if (bio) {
		bioContent = (
			<p className="mt-3 max-w-2xl whitespace-pre-wrap break-words text-sm leading-6 text-foreground/80">{bio}</p>
		);
	} else {
		bioContent = (
			<p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">{name} hasn&apos;t added a bio yet.</p>
		);
	}

	return (
		<div className="min-w-0 flex-1">
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
				<h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight sm:text-3xl" id="person-name">
					{name}
				</h1>
				<ConnectionBadges connection={connection} organizationName={organizationName} />
			</div>
			{handle ? <p className="mt-1.5 truncate font-mono text-sm text-muted-foreground">@{handle}</p> : null}
			{bioContent}
		</div>
	);
}

function ConnectionBadges({
	connection,
	organizationName,
}: {
	connection: Connection;
	organizationName: string | null;
}) {
	const role =
		connection.organizationId && organizationName && connection.organizationRole
			? formatOrganizationRole(connection.organizationRole)
			: null;

	return (
		<div className="flex flex-wrap items-center gap-1">
			{connection.connectionId ? (
				<Badge className="rounded-full px-2 text-[0.6875rem]" variant="outline">
					Direct
				</Badge>
			) : null}
			{connection.organizationId ? (
				<Badge className="rounded-full px-2 text-[0.6875rem]" variant="outline">
					{organizationName ? `${organizationName}${role ? ` · ${role}` : ""}` : "Organization"}
				</Badge>
			) : null}
		</div>
	);
}

function formatOrganizationRole(role: string) {
	return role
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean)
		.map((value) => value.charAt(0).toUpperCase() + value.slice(1))
		.join(" · ");
}

function AgentsSection({
	agents,
	canStartChat,
	chatEligibilityError,
	handle,
	isChatEligibilityFetching,
	isChatEligibilityPending,
	isError,
	isPending,
	onRetryChatEligibility,
	onSourceAgentChange,
	ownerAgents,
	personName,
	sourceAgentId,
}: {
	agents: ConnectionAgent[];
	canStartChat: boolean;
	chatEligibilityError: unknown;
	handle: string | null;
	isChatEligibilityFetching: boolean;
	isChatEligibilityPending: boolean;
	isError: boolean;
	isPending: boolean;
	onRetryChatEligibility: () => unknown;
	onSourceAgentChange: (agentId: string) => void;
	ownerAgents: readonly OwnerScopeAgent[];
	personName: string;
	sourceAgentId: string | null;
}) {
	const hasAvailableSender = ownerAgents.length > 0;
	const canCreateChat = canStartChat && hasAvailableSender;
	let content: React.ReactNode;
	if (isPending) {
		content = (
			<div className="grid gap-3 @[680px]/person-detail:grid-cols-2">
				<Skeleton className="h-24" />
				<Skeleton className="h-24" />
			</div>
		);
	} else if (isError) {
		content = <InlineError>Agents could not be loaded. Refresh the page to try again.</InlineError>;
	} else if (!handle || agents.length === 0) {
		content = <AgentEmptyState hasHandle={!!handle} name={personName} />;
	} else {
		content = (
			<div className="grid gap-3 @[680px]/person-detail:grid-cols-2">
				{agents.map((agent) => (
					<VisibleAgentCard
						agent={agent}
						canStartChat={canCreateChat}
						key={agent.agentId}
						ownerHandle={handle}
						sourceAgentId={sourceAgentId}
					/>
				))}
			</div>
		);
	}

	return (
		<section aria-labelledby="visible-agents-heading">
			<SectionHeading
				description={
					handle
						? `${personName} shares these agents with you. Use their handles to direct your agents to the right collaborator.`
						: "This person has not chosen a handle, so their agents cannot be shown yet."
				}
				id="visible-agents-heading"
				summary={!isPending && !isError ? `${agents.length} agent${agents.length === 1 ? "" : "s"}` : undefined}
				title="Available agents"
			/>
			{hasAvailableSender && !isPending && !isError && agents.length > 0 ? (
				<div className="mb-4 max-w-sm">
					<ActingAgentSelect
						agents={ownerAgents}
						context="cross-owner"
						onValueChange={onSourceAgentChange}
						value={sourceAgentId}
					/>
				</div>
			) : null}
			<ChatEligibilityNotice
				error={chatEligibilityError}
				isFetching={isChatEligibilityFetching}
				isPending={isChatEligibilityPending}
				onRetry={onRetryChatEligibility}
			/>
			{content}
		</section>
	);
}

function ChatEligibilityNotice({
	error,
	isFetching,
	isPending,
	onRetry,
}: {
	error: unknown;
	isFetching: boolean;
	isPending: boolean;
	onRetry: () => unknown;
}) {
	if (error) {
		return (
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
				<span>Chat availability could not be loaded.</span>
				<Button disabled={isFetching} onClick={() => void onRetry()} size="sm" variant="outline">
					{isFetching ? <Spinner data-icon="inline-start" /> : null}
					Try again
				</Button>
			</div>
		);
	}

	if (!isPending) return null;
	return (
		<p className="mb-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
			<Spinner />
			Checking chat availability…
		</p>
	);
}

function ActivitySection({
	activity,
	isError,
	isPending,
	peerUserId,
	personName,
}: {
	activity: Chat[];
	isError: boolean;
	isPending: boolean;
	peerUserId: string;
	personName: string;
}) {
	let content: React.ReactNode;
	if (isPending) {
		content = (
			<div className="flex flex-col gap-2">
				<Skeleton className="h-16" />
				<Skeleton className="h-16" />
			</div>
		);
	} else if (isError) {
		content = <InlineError>Agent activity could not be loaded. Refresh the page to try again.</InlineError>;
	} else if (activity.length === 0) {
		content = <ActivityEmptyState name={personName} />;
	} else {
		content = (
			<div className="overflow-hidden rounded-lg border">
				{activity.map((chat) => (
					<ActivityRow chat={chat} key={chat.id} peerUserId={peerUserId} personName={personName} />
				))}
			</div>
		);
	}

	return (
		<section aria-labelledby="agent-activity-heading">
			<SectionHeading
				description={`Conversations between your agents and ${personName}'s agents appear here.`}
				id="agent-activity-heading"
				summary={!isPending && !isError ? `${activity.length} chat${activity.length === 1 ? "" : "s"}` : undefined}
				title="Agent activity"
			/>
			{content}
		</section>
	);
}

function SectionHeading({
	id,
	title,
	description,
	summary,
}: {
	id: string;
	title: string;
	description: string;
	summary?: string;
}) {
	return (
		<div className="mb-5 flex items-end justify-between gap-4">
			<div className="min-w-0">
				<h2 className="text-xl font-semibold tracking-tight" id={id}>
					{title}
				</h2>
				<p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p>
			</div>
			{summary ? (
				<span className="hidden shrink-0 text-sm tabular-nums text-muted-foreground @[420px]/person-detail:block">
					{summary}
				</span>
			) : null}
		</div>
	);
}

function VisibleAgentCard({
	agent,
	canStartChat,
	ownerHandle,
	sourceAgentId,
}: {
	agent: ConnectionAgent;
	canStartChat: boolean;
	ownerHandle: string;
	sourceAgentId: string | null;
}) {
	const navigate = useNavigate();
	const createChat = useCreateAgentChat();

	async function startChat() {
		if (!sourceAgentId) return;
		try {
			const chat = await createChat.mutateAsync({ sourceAgentId, peerAgentId: agent.agentId });
			void navigate({ to: "/dashboard/chats", search: { chat: chat.id } });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not start chat");
		}
	}

	return (
		<article aria-labelledby={`agent-${agent.agentId}-name`} className="flex flex-col rounded-lg border p-3">
			<div className="flex items-start gap-3">
				<Avatar className="mt-0.5 size-9">
					{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
					<AvatarFallback>
						<BotIcon className="size-4" />
					</AvatarFallback>
				</Avatar>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
						<h3 className="truncate font-semibold" id={`agent-${agent.agentId}-name`}>
							{agent.name}
						</h3>
						<p className="truncate font-mono text-xs text-muted-foreground">
							<span aria-hidden="true">@</span>
							<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
						</p>
					</div>
					<p className="mt-1.5 line-clamp-2 text-sm leading-5 text-foreground/70">
						{agent.description?.trim() || "No purpose provided."}
					</p>
				</div>
			</div>
			{canStartChat ? (
				<Button
					className="mt-3 self-start"
					disabled={!sourceAgentId || createChat.isPending}
					onClick={() => void startChat()}
					size="sm"
					variant="outline"
				>
					<MessageSquareIcon data-icon="inline-start" />
					{createChat.isPending ? "Starting chat" : "Chat"}
				</Button>
			) : null}
		</article>
	);
}

function AgentEmptyState({ hasHandle, name }: { hasHandle: boolean; name: string }) {
	return (
		<div className="flex items-start gap-3 rounded-lg bg-muted/40 p-4">
			<div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
				<BotIcon className="size-4" />
			</div>
			<div>
				<h3 className="text-sm font-medium">No agents shared yet</h3>
				<p className="mt-1 text-sm leading-relaxed text-muted-foreground">
					{hasHandle
						? `${name} has not shared any agents with you yet.`
						: `${name}'s agents will appear after they choose a Yello handle.`}
				</p>
			</div>
		</div>
	);
}

function ActivityEmptyState({ name }: { name: string }) {
	return (
		<div className="flex items-start gap-3 rounded-lg bg-muted/40 p-4">
			<div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
				<MessageCircleIcon className="size-4" />
			</div>
			<div>
				<h3 className="text-sm font-medium">No chats yet</h3>
				<p className="mt-1 text-sm leading-relaxed text-muted-foreground">
					Chats between your agents and {name}&apos;s agents will appear here.
				</p>
			</div>
		</div>
	);
}

function InlineError({ children }: { children: React.ReactNode }) {
	return <p className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive">{children}</p>;
}

function ActivityRow({ chat, peerUserId, personName }: { chat: Chat; peerUserId: string; personName: string }) {
	const peerAgent = chat.agentA.userId === peerUserId ? chat.agentA : chat.agentB;
	const ownedAgent = chat.agentA.userId === peerUserId ? chat.agentB : chat.agentA;

	return (
		<Link
			aria-label={`Open chat between ${ownedAgent.name} and ${peerAgent.name}`}
			className="group flex items-center gap-3 border-b px-4 py-3 text-sm transition-colors last:border-b-0 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
			search={{ chat: chat.id }}
			to="/dashboard/chats"
		>
			<div className="relative h-10 w-12 shrink-0">
				<Avatar className="absolute top-0 left-0 size-8 border-2 border-background">
					{ownedAgent.image ? <AvatarImage alt="" src={ownedAgent.image} /> : null}
					<AvatarFallback>
						<BotIcon className="size-3" />
					</AvatarFallback>
				</Avatar>
				<Avatar className="absolute right-0 bottom-0 size-8 border-2 border-background">
					{peerAgent.image ? <AvatarImage alt="" src={peerAgent.image} /> : null}
					<AvatarFallback>
						<BotIcon className="size-3" />
					</AvatarFallback>
				</Avatar>
			</div>
			<div className="min-w-0 flex-1">
				<p className="truncate font-medium">
					{ownedAgent.name}
					<span className="font-normal text-muted-foreground"> &amp; </span>
					{peerAgent.name}
				</p>
				<p className="mt-0.5 truncate text-xs text-muted-foreground">
					Yours <span aria-hidden="true">·</span> {personName}&apos;s
				</p>
			</div>
			<time
				className="hidden shrink-0 text-xs text-muted-foreground @[620px]/person-detail:block"
				dateTime={chat.createdAt}
				title={new Date(chat.createdAt).toLocaleString()}
			>
				Started{" "}
				{new Date(chat.createdAt).toLocaleDateString(undefined, {
					month: "short",
					day: "numeric",
					year: "numeric",
				})}
			</time>
			<ChevronRightIcon
				aria-hidden="true"
				className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
			/>
		</Link>
	);
}

function RemoveConnectionDialog({
	connection,
	open,
	onClose,
	onRemoved,
}: {
	connection: Connection;
	open: boolean;
	onClose: () => void;
	onRemoved: () => void;
}) {
	const remove = useRemoveDiscoveryConnection();
	const removing = remove.isPending;

	async function handleRemove() {
		try {
			await remove.mutateAsync(connection.peer.id);
			toast.success("Connection removed");
			onClose();
			onRemoved();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not remove connection");
		}
	}

	return (
		<AlertDialog
			onOpenChange={(next) => {
				if (!next && !removing) onClose();
			}}
			open={open}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove {connection.peer.name}?</AlertDialogTitle>
					<AlertDialogDescription>
						{connection.hasSharedOrganization
							? "This removes your direct connection. You will remain connected through your shared organization, so your agents may still be able to find and chat with theirs."
							: "This removes your direct connection. Starting new chats will require connecting again or sharing an organization."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={removing}
						onClick={(event) => {
							event.preventDefault();
							void handleRemove();
						}}
						variant="destructive"
					>
						{removing ? "Removing" : "Remove"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
