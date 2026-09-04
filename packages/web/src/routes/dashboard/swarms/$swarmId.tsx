import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeftIcon, CircleAlertIcon, LoaderIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { SwarmMembersTable } from "@/components/swarms/swarm-members-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api-client";
import type { Chat, SwarmMember } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { useChats, useEndSwarm, useRemoveSwarmMember, useSwarm, useUpdateSwarm } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/swarms/$swarmId")({
	component: SwarmDetailPage,
});

function SwarmDetailPage() {
	const { swarmId } = Route.useParams();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const viewerId = session?.user.id;
	const swarmQuery = useSwarm(swarmId, viewerId);
	const chatsQuery = useChats(undefined, { enabled: !!viewerId, viewerId, swarmId });
	const endSwarm = useEndSwarm();
	const removeMember = useRemoveSwarmMember();
	const updateSwarm = useUpdateSwarm();
	const [confirmEnd, setConfirmEnd] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState<SwarmMember | null>(null);

	if (sessionPending || swarmQuery.isPending) {
		return (
			<div className="flex flex-1 items-center justify-center" role="status">
				<LoaderIcon aria-hidden="true" className="size-6 animate-spin text-muted-foreground" />
				<span className="sr-only">Loading swarm</span>
			</div>
		);
	}

	if (swarmQuery.isError) {
		return <SwarmLoadError error={swarmQuery.error} onRetry={() => void swarmQuery.refetch()} />;
	}

	const detail = swarmQuery.data?.pages[0];
	if (!detail) {
		return <SwarmNotFound />;
	}

	const { swarm, canManage } = detail;
	const members = swarmQuery.data.pages.flatMap((page) => page.members);
	const swarmChats = chatsQuery.data ?? [];
	const isActive = swarm.status === "active";

	async function handleVisibility(visibility: "private" | "organization" | "public") {
		try {
			await updateSwarm.mutateAsync({ swarmId: swarm.id, visibility });
			toast.success(`${swarm.name} is now ${visibility}.`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Unable to update swarm visibility");
		}
	}

	async function handleEnd() {
		try {
			const result = await endSwarm.mutateAsync(swarm.id);
			toast.success(`${swarm.name} ended: ${result.removedMembers} members removed.`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Unable to end the swarm");
		} finally {
			setConfirmEnd(false);
		}
	}

	async function handleRemove(member: SwarmMember) {
		try {
			await removeMember.mutateAsync({ swarmId: swarm.id, agentProfileId: member.agentProfileId });
			toast.success(`${member.handle} removed from ${swarm.name}.`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Unable to remove the member");
		} finally {
			setConfirmRemove(null);
		}
	}

	return (
		<div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 lg:p-8">
			<Button asChild className="min-h-11 w-fit sm:min-h-9" variant="ghost">
				<Link to="/dashboard/swarms">
					<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
				</Link>
			</Button>

			<Card>
				<CardHeader className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<CardTitle className="font-mono break-all">{swarm.name}</CardTitle>
							<Badge className="capitalize" variant={isActive ? "default" : "secondary"}>
								{swarm.status}
							</Badge>
							<AgentVisibilityBadge visibility={swarm.visibility} />
						</div>
						<CardDescription>
							{members.length} {members.length === 1 ? "member" : "members"}
							{swarmQuery.hasNextPage ? " loaded" : ""}
							{swarm.endedAt ? ` · ended ${new Date(swarm.endedAt).toLocaleString()}` : ""}
						</CardDescription>
					</div>
					{isActive && canManage ? (
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
							<Select
								disabled={updateSwarm.isPending}
								onValueChange={(value) => void handleVisibility(value as "private" | "organization" | "public")}
								value={swarm.visibility}
							>
								<SelectTrigger aria-label="Swarm visibility" className="min-h-11 w-full sm:min-h-9 sm:w-36">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="private">Private</SelectItem>
										<SelectItem value="organization">Organization</SelectItem>
										<SelectItem value="public">Contacts</SelectItem>
									</SelectGroup>
								</SelectContent>
							</Select>
							<Button
								className="min-h-11 sm:min-h-9"
								disabled={endSwarm.isPending}
								onClick={() => setConfirmEnd(true)}
								variant="destructive"
							>
								End swarm
							</Button>
						</div>
					) : null}
				</CardHeader>
				<CardContent className="flex flex-col gap-6">
					<SwarmMembersTable
						canManage={isActive && canManage}
						members={members}
						onRemove={setConfirmRemove}
						removing={removeMember.isPending ? removeMember.variables?.agentProfileId : null}
					/>
					{swarmQuery.hasNextPage ? (
						<div className="flex flex-col items-center gap-2">
							<Button
								className="min-h-11 sm:min-h-9"
								disabled={swarmQuery.isFetchingNextPage}
								onClick={() => void swarmQuery.fetchNextPage()}
								variant="outline"
							>
								{swarmQuery.isFetchingNextPage ? (
									<LoaderIcon aria-hidden="true" className="animate-spin" data-icon="inline-start" />
								) : null}
								{swarmQuery.isFetchingNextPage ? "Loading members…" : "Load more members"}
							</Button>
							{swarmQuery.isFetchNextPageError ? (
								<p className="text-sm text-destructive" role="alert">
									Unable to load more members. Try again.
								</p>
							) : null}
						</div>
					) : null}

					<SwarmChats
						chats={swarmChats}
						error={chatsQuery.isError ? chatsQuery.error : null}
						members={members}
						onRetry={() => void chatsQuery.refetch()}
					/>
				</CardContent>
			</Card>

			<AlertDialog onOpenChange={(open) => !open && setConfirmRemove(null)} open={!!confirmRemove}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Remove {confirmRemove?.handle}?</AlertDialogTitle>
						<AlertDialogDescription>
							The agent leaves the swarm and keeps its credentials, profile, and transcripts.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={removeMember.isPending}
							onClick={(event) => {
								event.preventDefault();
								if (confirmRemove) void handleRemove(confirmRemove);
							}}
						>
							{removeMember.isPending ? "Removing…" : "Remove"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			<AlertDialog onOpenChange={setConfirmEnd} open={confirmEnd}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>End {swarm.name}?</AlertDialogTitle>
						<AlertDialogDescription>
							Every member is removed. The agents keep their credentials, profiles, and transcripts.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction disabled={endSwarm.isPending} onClick={() => void handleEnd()}>
							{endSwarm.isPending ? "Ending…" : "End swarm"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

function SwarmLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
	if (error instanceof ApiError && error.status === 404) {
		return <SwarmNotFound />;
	}

	return (
		<div className="flex flex-1 items-center justify-center p-4 lg:p-6">
			<Alert className="max-w-lg" variant="destructive">
				<CircleAlertIcon aria-hidden="true" />
				<AlertTitle>
					<h1>Unable to load swarm</h1>
				</AlertTitle>
				<AlertDescription className="flex flex-col items-start gap-3">
					<p>{errorMessage(error, "Check your connection, then try again.")}</p>
					<div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
						<Button asChild className="min-h-11 sm:min-h-8" size="sm" variant="outline">
							<Link to="/dashboard/swarms">
								<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
							</Link>
						</Button>
						<Button className="min-h-11 sm:min-h-8" onClick={onRetry} size="sm">
							Try again
						</Button>
					</div>
				</AlertDescription>
			</Alert>
		</div>
	);
}

function SwarmNotFound() {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
			<h1 className="display text-2xl">Swarm not found</h1>
			<p className="text-sm text-muted-foreground">This swarm is not available to you.</p>
			<Button asChild className="min-h-11 sm:min-h-9" variant="outline">
				<Link to="/dashboard/swarms">
					<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
				</Link>
			</Button>
		</div>
	);
}

function SwarmChats({
	chats,
	error,
	members,
	onRetry,
}: {
	chats: Chat[];
	error: unknown;
	members: SwarmMember[];
	onRetry: () => void;
}) {
	if (error) {
		return (
			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium">Chats between members</h2>
				<Alert variant="destructive">
					<CircleAlertIcon aria-hidden="true" />
					<AlertTitle>Unable to load chats</AlertTitle>
					<AlertDescription className="flex flex-col items-start gap-3">
						<p>{errorMessage(error, "Check your connection, then try again.")}</p>
						<Button className="min-h-11 sm:min-h-8" onClick={onRetry} size="sm" variant="outline">
							Try again
						</Button>
					</AlertDescription>
				</Alert>
			</section>
		);
	}

	if (chats.length === 0) {
		return (
			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium">Chats between members</h2>
				<p className="text-sm text-muted-foreground">
					No chats between members yet. They appear here as members open them.
				</p>
			</section>
		);
	}

	const memberById = new Map(members.map((member) => [member.agentProfileId, member]));
	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-sm font-medium">Chats between members</h2>
			<ul className="flex flex-col gap-2">
				{chats.map((chat) => (
					<li key={chat.id}>
						<Link
							className="flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted"
							search={{ chat: chat.id }}
							to="/dashboard/chats"
						>
							<MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
							<span className="font-mono break-all">
								{memberById.get(chat.agentAId)?.handle ?? chat.agentA.handle} ↔{" "}
								{memberById.get(chat.agentBId)?.handle ?? chat.agentB.handle}
							</span>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}
