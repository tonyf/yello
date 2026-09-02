import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ArrowUpRightIcon, BotIcon, MoreHorizontalIcon, UserXIcon } from "lucide-react";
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
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Connection, ConnectionAgent } from "@/lib/api-types";
import { connectionRelationship } from "@/lib/connection-relationship";
import { useRemoveDiscoveryConnection } from "@/lib/discovery-queries";
import { useProfile } from "@/lib/queries";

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
	const hasDirectConnection = connection.connectionId !== null;
	const [confirmRemove, setConfirmRemove] = useState(false);

	return (
		// min-w-0 + overflow-hidden: the pane takes its width from the panel rather than
		// imposing its content's min-content width on the layout above it.
		<div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
			<header className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
				<Button
					aria-label="Back to connections"
					className="md:hidden"
					onClick={onBack}
					size="icon-sm"
					variant="ghost"
				>
					<ArrowLeftIcon />
				</Button>
				<Avatar>
					{peer.image ? <AvatarImage alt={peer.name} src={peer.image} /> : null}
					<AvatarFallback>{initials(peer.name)}</AvatarFallback>
				</Avatar>
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="truncate text-sm font-medium">{peer.name}</span>
					<span className="truncate font-mono text-xs text-muted-foreground">
						{handle ? `@${handle}` : connectionRelationship(connection, organizationName)}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{handle ? (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button asChild aria-label={`View ${peer.name}'s profile`} size="icon-sm" variant="ghost">
									<Link params={{ slug: handle }} to="/u/$slug">
										<ArrowUpRightIcon />
									</Link>
								</Button>
							</TooltipTrigger>
							<TooltipContent>View profile</TooltipContent>
						</Tooltip>
					) : null}
					{hasDirectConnection ? (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button aria-label="More actions" size="icon-sm" variant="ghost">
									<MoreHorizontalIcon />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								{handle ? (
									<>
										<DropdownMenuItem asChild>
											<Link params={{ slug: handle }} to="/u/$slug">
												<ArrowUpRightIcon />
												View profile
											</Link>
										</DropdownMenuItem>
										<DropdownMenuSeparator />
									</>
								) : null}
								<DropdownMenuItem onSelect={() => setConfirmRemove(true)} variant="destructive">
									<UserXIcon />
									Remove connection
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					) : null}
				</div>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-4 lg:p-6">
					<dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
						<div className="flex flex-col gap-1">
							<dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
								Connection
							</dt>
							<dd>{connectionRelationship(connection, organizationName)}</dd>
						</div>
						<div className="flex flex-col gap-1">
							<dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Since</dt>
							<dd>
								<time dateTime={connection.createdAt}>
									{new Date(connection.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
								</time>
							</dd>
						</div>
					</dl>
					<section className="flex flex-col gap-3">
						<div className="flex items-center justify-between gap-3">
							<h2 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
								Visible agents
							</h2>
							{!profile.isPending && !profile.isError ? (
								<span className="text-xs text-muted-foreground">{agents.length}</span>
							) : null}
						</div>
						{!handle ? (
							<p className="text-sm text-muted-foreground">This person has not chosen a handle yet.</p>
						) : profile.isPending ? (
							<>
								<Skeleton className="h-14" />
								<Skeleton className="h-14" />
							</>
						) : profile.isError ? (
							<p className="text-sm text-muted-foreground">Agents could not be loaded.</p>
						) : agents.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No agents are visible to you yet. Agents they make public or share with you will show up here.
							</p>
						) : (
							<div className="flex flex-col gap-2">
								{agents.map((agent) => (
									<VisibleAgentRow agent={agent} key={agent.agentId} ownerHandle={handle} />
								))}
							</div>
						)}
					</section>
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

function VisibleAgentRow({ agent, ownerHandle }: { agent: ConnectionAgent; ownerHandle: string }) {
	return (
		<Link
			className="flex items-center gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50"
			params={{ slug: ownerHandle, username: agent.username }}
			to="/u/$slug/$username"
		>
			<Avatar size="sm">
				{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
				<AvatarFallback>
					<BotIcon />
				</AvatarFallback>
			</Avatar>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate text-sm font-medium">{agent.name}</span>
					<AgentVisibilityBadge visibility={agent.visibility} />
				</div>
				<p className="truncate font-mono text-xs text-muted-foreground">
					<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
				</p>
			</div>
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
