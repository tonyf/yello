import { Link } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	ChevronRightIcon,
	MessageCircleIcon,
	MoreHorizontalIcon,
	UserXIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { DATE_FORMAT } from "@/components/agents/types";
import { initials } from "@/components/connections/people-list";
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
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import type { Chat, Connection, ConnectionAgent } from "@/lib/api-types";
import { connectionRelationship } from "@/lib/connection-relationship";
import { useRemoveDiscoveryConnection } from "@/lib/discovery-queries";
import { useChats, useProfile } from "@/lib/queries";

export function PersonDetail({
	connection,
	organizationName,
	viewerId,
	onBack,
	onRemoved,
}: {
	connection: Connection;
	organizationName: string | null;
	viewerId: string;
	onBack: () => void;
	onRemoved: () => void;
}) {
	const { peer } = connection;
	const handle = peer.username;
	const profile = useProfile(handle ?? undefined, { enabled: !!handle, viewerId });
	const agents = profile.data?.agents ?? [];
	const chats = useChats(undefined, { enabled: !!handle, viewerId });
	const peerAgentIds = new Set(agents.map((agent) => agent.agentId));
	const agentActivity = (chats.data ?? []).filter(
		(chat) => peerAgentIds.has(chat.agentAId) || peerAgentIds.has(chat.agentBId),
	);
	const person = profile.data?.profile ?? peer;
	const hasDirectConnection = connection.connectionId !== null;
	const [confirmRemove, setConfirmRemove] = useState(false);

	return (
		// min-w-0 + overflow-hidden: the pane takes its width from the panel rather than
		// imposing its content's min-content width on the layout above it.
		<div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
			<header className="flex shrink-0 items-center gap-2 border-b px-2 py-2 md:hidden">
				<Button aria-label="Back to connections" onClick={onBack} size="icon-sm" variant="ghost">
					<ArrowLeftIcon />
				</Button>
				<span className="truncate text-sm font-medium">{person.name}</span>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<section className="border-b">
					<div className="mx-auto flex w-full max-w-4xl items-start gap-4 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
						<Avatar className="size-16 rounded-lg sm:size-20">
							{person.image ? <AvatarImage alt={person.name} src={person.image} /> : null}
							<AvatarFallback className="rounded-lg text-lg">{initials(person.name)}</AvatarFallback>
						</Avatar>
						<div className="min-w-0 flex-1 pt-1">
							<h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{person.name}</h1>
							{handle ? (
								<p className="mt-1 truncate font-mono text-sm text-muted-foreground">@{handle}</p>
							) : null}
							<p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
								<span>{connectionRelationship(connection, organizationName)}</span>
								<span aria-hidden="true">·</span>
								<span>
									Connected{" "}
									<time dateTime={connection.createdAt}>
										{new Date(connection.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
									</time>
								</span>
							</p>
						</div>
						{hasDirectConnection ? (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button aria-label="More actions" className="shrink-0" size="icon-sm" variant="ghost">
										<MoreHorizontalIcon />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem onSelect={() => setConfirmRemove(true)} variant="destructive">
										<UserXIcon />
										Remove connection
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						) : null}
					</div>
				</section>
				<div className="mx-auto flex w-full max-w-4xl flex-col gap-10 px-4 py-7 sm:px-6 lg:px-8 lg:py-9">
					<AgentsSection
						agents={agents}
						handle={handle}
						isError={profile.isError}
						isPending={!!handle && profile.isPending}
						personName={person.name}
					/>
					<ActivitySection
						activity={agentActivity}
						isError={profile.isError || chats.isError}
						isPending={!!handle && (profile.isPending || chats.isPending)}
						peerAgentIds={peerAgentIds}
						personName={person.name}
					/>
				</div>
			</div>
			<RemoveConnectionDialog
				connection={connection}
				onClose={() => setConfirmRemove(false)}
				onRemoved={onRemoved}
				open={confirmRemove}
			/>
		</div>
	);
}

function AgentsSection({
	agents,
	handle,
	isError,
	isPending,
	personName,
}: {
	agents: ConnectionAgent[];
	handle: string | null;
	isError: boolean;
	isPending: boolean;
	personName: string;
}) {
	let content: React.ReactNode;
	if (isPending) {
		content = (
			<div className="grid gap-3 sm:grid-cols-2">
				<Skeleton className="h-36" />
				<Skeleton className="h-36" />
			</div>
		);
	} else if (isError) {
		content = <InlineError>Agents could not be loaded. Refresh the page to try again.</InlineError>;
	} else if (!handle || agents.length === 0) {
		content = <AgentEmptyState hasHandle={!!handle} name={personName} />;
	} else {
		content = (
			<div className="grid gap-3 sm:grid-cols-2">
				{agents.map((agent) => (
					<VisibleAgentCard agent={agent} key={agent.agentId} ownerHandle={handle} />
				))}
			</div>
		);
	}

	return (
		<section aria-labelledby="visible-agents-heading">
			<SectionHeading
				description={
					handle
						? `Agents ${personName} shares with you. Use these handles when directing your agents.`
						: "This person has not chosen a handle, so their agents cannot be shown yet."
				}
				id="visible-agents-heading"
				summary={!isPending && !isError ? `${agents.length} agent${agents.length === 1 ? "" : "s"}` : undefined}
				title="Agents you can reach"
			/>
			{content}
		</section>
	);
}

function ActivitySection({
	activity,
	isError,
	isPending,
	peerAgentIds,
	personName,
}: {
	activity: Chat[];
	isError: boolean;
	isPending: boolean;
	peerAgentIds: Set<string>;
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
					<ActivityRow chat={chat} key={chat.id} peerAgentIds={peerAgentIds} personName={personName} />
				))}
			</div>
		);
	}

	return (
		<section aria-labelledby="agent-activity-heading">
			<SectionHeading
				description={`Chats between your agents and ${personName}'s agents.`}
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
		<div className="mb-4 flex items-start justify-between gap-4">
			<div className="min-w-0">
				<h2 className="text-lg font-semibold" id={id}>
					{title}
				</h2>
				<p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p>
			</div>
			{summary ? <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{summary}</span> : null}
		</div>
	);
}

function VisibleAgentCard({ agent, ownerHandle }: { agent: ConnectionAgent; ownerHandle: string }) {
	return (
		<Link
			aria-label={`Open details for ${agent.name}`}
			className="group flex min-h-36 flex-col rounded-lg border p-4 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			params={{ slug: ownerHandle, username: agent.username }}
			to="/u/$slug/$username"
		>
			<div className="flex items-start gap-3">
				<Avatar>
					{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
					<AvatarFallback>
						<BotIcon />
					</AvatarFallback>
				</Avatar>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<h3 className="truncate font-medium">{agent.name}</h3>
						<AgentVisibilityBadge visibility={agent.visibility} />
					</div>
					<p className="mt-0.5 truncate text-xs text-muted-foreground">
						<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
					</p>
				</div>
				<ChevronRightIcon
					aria-hidden="true"
					className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
				/>
			</div>
			<p className="mt-3 line-clamp-3 text-sm leading-relaxed text-muted-foreground">
				{agent.description?.trim() || "No description provided."}
			</p>
		</Link>
	);
}

function AgentEmptyState({ hasHandle, name }: { hasHandle: boolean; name: string }) {
	return (
		<div className="flex items-start gap-3 rounded-lg bg-muted/40 p-4">
			<div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
				<BotIcon className="size-4" />
			</div>
			<div>
				<h3 className="text-sm font-medium">No agents visible</h3>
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
				<h3 className="text-sm font-medium">No agent activity yet</h3>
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

function ActivityRow({
	chat,
	peerAgentIds,
	personName,
}: {
	chat: Chat;
	peerAgentIds: Set<string>;
	personName: string;
}) {
	const peerAgent = peerAgentIds.has(chat.agentAId) ? chat.agentA : chat.agentB;
	const ownedAgent = peerAgentIds.has(chat.agentAId) ? chat.agentB : chat.agentA;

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
				className="hidden shrink-0 text-xs text-muted-foreground sm:block"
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
						Your agents and theirs will no longer be able to find or chat with each other unless you connect
						again.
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
