import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeftIcon, LoaderIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { SwarmMembersTable } from "@/components/swarms/swarm-members-table";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SwarmMember } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { useChats, useEndSwarm, useRemoveSwarmMember, useSwarm, useUpdateSwarm } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/swarms/$swarmId")({
	component: SwarmDetailPage,
});

export function SwarmDetailPage() {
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
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	const detail = swarmQuery.data;
	if (!detail) {
		return (
			<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
				<h1 className="display text-2xl">Swarm not found</h1>
				<p className="text-sm text-muted-foreground">This swarm is not available to you.</p>
				<Button asChild variant="outline">
					<Link to="/dashboard/swarms">
						<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
					</Link>
				</Button>
			</div>
		);
	}

	const { swarm, members, canManage } = detail;
	const memberById = new Map(members.map((member) => [member.agentProfileId, member]));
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
			<Button asChild className="w-fit" variant="ghost">
				<Link to="/dashboard/swarms">
					<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
				</Link>
			</Button>

			<Card>
				<CardHeader className="flex-row items-start justify-between gap-4">
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<CardTitle className="font-mono">{swarm.name}</CardTitle>
							<Badge className="capitalize" variant={isActive ? "default" : "secondary"}>
								{swarm.status}
							</Badge>
							<AgentVisibilityBadge visibility={swarm.visibility} />
						</div>
						<CardDescription>
							{members.length} members
							{swarm.endedAt ? ` · ended ${new Date(swarm.endedAt).toLocaleString()}` : ""}
						</CardDescription>
					</div>
					{isActive && canManage ? (
						<div className="flex items-center gap-2">
							<Select
								disabled={updateSwarm.isPending}
								onValueChange={(value) => void handleVisibility(value as "private" | "organization" | "public")}
								value={swarm.visibility}
							>
								<SelectTrigger aria-label="Swarm visibility" className="w-36">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="private">Private</SelectItem>
									<SelectItem value="organization">Organization</SelectItem>
									<SelectItem value="public">Contacts</SelectItem>
								</SelectContent>
							</Select>
							<Button disabled={endSwarm.isPending} onClick={() => setConfirmEnd(true)} variant="destructive">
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

					<section className="flex flex-col gap-3">
						<h2 className="text-sm font-medium">Chats between members</h2>
						{swarmChats.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No chats between members yet. They appear here as members open them.
							</p>
						) : (
							<ul className="flex flex-col gap-2">
								{swarmChats.map((chat) => {
									const a = memberById.get(chat.agentAId);
									const b = memberById.get(chat.agentBId);
									return (
										<li key={chat.id}>
											<Link
												className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted"
												search={{ chat: chat.id }}
												to="/dashboard/chats"
											>
												<MessageSquareIcon className="size-4 text-muted-foreground" />
												<span className="font-mono">
													{a?.role ?? chat.agentA.username} ↔ {b?.role ?? chat.agentB.username}
												</span>
											</Link>
										</li>
									);
								})}
							</ul>
						)}
					</section>
				</CardContent>
			</Card>

			<AlertDialog onOpenChange={(open) => !open && setConfirmRemove(null)} open={!!confirmRemove}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Remove {confirmRemove?.handle}?</AlertDialogTitle>
						<AlertDialogDescription>
							{confirmRemove?.createdBySwarm
								? "This agent was created by the swarm, so its runtime credentials are revoked and it stops immediately. Its profile and transcripts stay readable."
								: "The agent leaves the swarm and keeps its credentials, profile, and transcripts."}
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
							Every member is removed and the agent runtimes this swarm created are revoked. Their profiles and
							transcripts stay readable. Existing agents keep their credentials.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction onClick={() => void handleEnd()}>End swarm</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
