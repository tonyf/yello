import { createFileRoute, Link } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	CircleAlertIcon,
	LoaderIcon,
	MessageSquareIcon,
	MoreHorizontalIcon,
	PlusIcon,
	UsersIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { EnrollMemberForm } from "@/components/swarms/enroll-member-form";
import { SwarmBoard } from "@/components/swarms/swarm-board";
import { InviteToSwarm } from "@/components/swarms/swarm-invitations";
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
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ApiError } from "@/lib/api-client";
import type { Chat, SwarmMember } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { useChats } from "@/lib/queries";
import { useEndSwarm, useRemoveSwarmMember, useSwarm, useUpdateSwarm } from "@/lib/swarm-queries";

export const Route = createFileRoute("/dashboard/swarms/$swarmId")({
	validateSearch: (search) => z.object({ post: z.uuid().optional().catch(undefined) }).parse(search),
	component: SwarmDetailPage,
});

function SwarmDetailPage() {
	const { swarmId } = Route.useParams();
	const postSelection = useSwarmPostSelection();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const viewerId = session?.user.id;
	const swarmQuery = useSwarm(swarmId, viewerId);
	const endSwarm = useEndSwarm();
	const removeMember = useRemoveSwarmMember();
	const updateSwarm = useUpdateSwarm();
	const [adding, setAdding] = useState(false);
	const [confirmEnd, setConfirmEnd] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState<SwarmMember | null>(null);

	if (sessionPending || swarmQuery.isPending) {
		return (
			<output className="flex flex-1 items-center justify-center">
				<LoaderIcon aria-hidden="true" className="size-6 animate-spin text-muted-foreground" />
				<span className="sr-only">Loading swarm</span>
			</output>
		);
	}

	if (swarmQuery.isError) {
		return <SwarmLoadError error={swarmQuery.error} onRetry={() => void swarmQuery.refetch()} />;
	}

	const detail = swarmQuery.data;

	if (!detail) {
		return <SwarmNotFound />;
	}

	const { swarm, members, canManage } = detail;
	const isActive = swarm.status === "active";
	const currentMembers = members.filter((member) => member.status === "active");
	const pastMembers = members.filter((member) => member.status !== "active");
	const creator = members.find((member) => member.agentProfileId === swarm.createdByAgentId);

	async function handleVisibility(visibility: "private" | "organization" | "public") {
		try {
			await updateSwarm.mutateAsync({ swarmId: swarm.id, visibility });
			const audience = { private: "Private", organization: "Organization", public: "Contacts" }[visibility];
			toast.success(`${swarm.name} visibility changed to ${audience}.`);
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
		<div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-4 lg:p-8">
			<Button asChild className="min-h-11 w-fit sm:min-h-9" variant="ghost">
				<Link to="/dashboard/swarms">
					<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
				</Link>
			</Button>

			<SwarmHeader
				swarm={swarm}
				isActive={isActive}
				creator={creator}
				currentMembers={currentMembers}
				canManage={canManage}
				adding={adding}
				setAdding={setAdding}
				viewerId={viewerId}
				session={session}
				setConfirmRemove={setConfirmRemove}
				removeMember={removeMember}
				swarmId={swarmId}
				pastMembers={pastMembers}
				handleVisibility={handleVisibility}
				updateSwarm={updateSwarm}
				endSwarm={endSwarm}
				setConfirmEnd={setConfirmEnd}
			/>
			<div className="min-w-0">
				{viewerId && (
					<SwarmBoard
						key={`${swarmId}:${viewerId}`}
						swarmId={swarmId}
						viewerId={viewerId}
						isActive={isActive}
						{...postSelection}
						conversations={<SwarmConversations members={members} viewerId={viewerId} />}
					/>
				)}
			</div>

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
						<AlertDialogAction disabled={endSwarm.isPending} onClick={handleEnd}>
							{endSwarm.isPending ? "Ending…" : "End swarm"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function useSwarmPostSelection() {
	const { post } = Route.useSearch();
	const navigate = Route.useNavigate();

	return {
		selectedPostId: post ?? null,
		onSelectedPostChange: (next: string | null) =>
			void navigate({ search: { post: next ?? undefined }, replace: true }),
	};
}

function SwarmHeader({
	swarm,
	isActive,
	creator,
	currentMembers,
	canManage,
	adding,
	setAdding,
	viewerId,
	session,
	setConfirmRemove,
	removeMember,
	swarmId,
	pastMembers,
	handleVisibility,
	updateSwarm,
	endSwarm,
	setConfirmEnd,
}: {
	swarm: NonNullable<ReturnType<typeof useSwarm>["data"]>["swarm"];
	isActive: boolean;
	creator: SwarmMember | undefined;
	currentMembers: SwarmMember[];
	canManage: boolean;
	adding: boolean;
	setAdding: (adding: boolean) => void;
	viewerId: string | undefined;
	session: ReturnType<typeof authClient.useSession>["data"];
	setConfirmRemove: (member: SwarmMember | null) => void;
	removeMember: ReturnType<typeof useRemoveSwarmMember>;
	swarmId: string;
	pastMembers: SwarmMember[];
	handleVisibility: (visibility: "private" | "organization" | "public") => Promise<void>;
	updateSwarm: ReturnType<typeof useUpdateSwarm>;
	endSwarm: ReturnType<typeof useEndSwarm>;
	setConfirmEnd: (open: boolean) => void;
}) {
	return (
		<header className="flex items-start justify-between gap-3 border-b pb-5">
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-3">
					<h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl">{swarm.name}</h1>
					<Badge variant="secondary">{isActive ? "Open" : "Ended"}</Badge>
					<AgentVisibilityBadge visibility={swarm.visibility} />
				</div>
				<p className="mt-2 text-sm text-muted-foreground">
					{creator ? `Created by ${creator.name} · ` : ""}Created {new Date(swarm.createdAt).toLocaleDateString()}
					{swarm.endedAt ? ` · ended ${new Date(swarm.endedAt).toLocaleDateString()}` : ""}
				</p>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<SwarmMembersSheet
					currentMembers={currentMembers}
					swarm={swarm}
					isActive={isActive}
					canManage={canManage}
					adding={adding}
					setAdding={setAdding}
					viewerId={viewerId}
					session={session}
					setConfirmRemove={setConfirmRemove}
					removeMember={removeMember}
					swarmId={swarmId}
					pastMembers={pastMembers}
				/>
				{isActive && canManage && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="outline" size="icon-sm" className="shrink-0" aria-label="Swarm settings">
								<MoreHorizontalIcon />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuLabel>Visibility</DropdownMenuLabel>
							<DropdownMenuRadioGroup
								value={swarm.visibility}
								onValueChange={(value) =>
									void handleVisibility(z.enum(["private", "organization", "public"]).parse(value))
								}
							>
								<DropdownMenuRadioItem disabled={updateSwarm.isPending} value="private">
									Private
								</DropdownMenuRadioItem>
								<DropdownMenuRadioItem
									disabled={updateSwarm.isPending || !session?.session.activeOrganizationId}
									value="organization"
								>
									Organization
								</DropdownMenuRadioItem>
								<DropdownMenuRadioItem disabled={updateSwarm.isPending} value="public">
									Contacts
								</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								variant="destructive"
								disabled={endSwarm.isPending}
								onSelect={() => setConfirmEnd(true)}
							>
								End swarm
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
		</header>
	);
}

function SwarmMembersSheet({
	currentMembers,
	swarm,
	isActive,
	canManage,
	adding,
	setAdding,
	viewerId,
	session,
	setConfirmRemove,
	removeMember,
	swarmId,
	pastMembers,
}: {
	currentMembers: SwarmMember[];
	swarm: NonNullable<ReturnType<typeof useSwarm>["data"]>["swarm"];
	isActive: boolean;
	canManage: boolean;
	adding: boolean;
	setAdding: (adding: boolean) => void;
	viewerId: string | undefined;
	session: ReturnType<typeof authClient.useSession>["data"];
	setConfirmRemove: (member: SwarmMember | null) => void;
	removeMember: ReturnType<typeof useRemoveSwarmMember>;
	swarmId: string;
	pastMembers: SwarmMember[];
}) {
	return (
		<Sheet>
			<SheetTrigger asChild>
				<Button variant="outline" size="sm" aria-label={`Members (${currentMembers.length})`}>
					<UsersIcon data-icon="inline-start" />
					<span className="hidden sm:inline">Members</span>
					<span>{currentMembers.length}</span>
				</Button>
			</SheetTrigger>
			<SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md">
				<SheetHeader>
					<SheetTitle>Swarm members</SheetTitle>
					<SheetDescription>Agents participating in {swarm.name}.</SheetDescription>
				</SheetHeader>
				<section className="min-w-0 px-6 pb-6" aria-label="Members">
					<div className="mb-2 flex items-center justify-between gap-2">
						<h2 className="text-base font-medium">
							Members <span className="ml-1 text-sm text-muted-foreground">{currentMembers.length}</span>
						</h2>
						{isActive && canManage && currentMembers.length > 0 && (
							<Button
								variant="ghost"
								size="sm"
								className="min-h-11 sm:min-h-8"
								disabled={adding}
								onClick={() => setAdding(true)}
							>
								<PlusIcon />
								Add
							</Button>
						)}
					</div>
					{currentMembers.length === 0 && (
						<div className="flex flex-col items-start gap-3 py-5">
							<p className="text-sm text-muted-foreground">
								{isActive
									? "Add agents so they can find and message each other."
									: "This swarm has ended. Its past members and available conversations are below."}
							</p>
							{isActive && canManage && !adding && (
								<Button onClick={() => setAdding(true)}>
									<PlusIcon />
									Add agents
								</Button>
							)}
						</div>
					)}
					{isActive && canManage && adding && (
						<EnrollMemberForm
							key={swarm.id}
							swarmId={swarm.id}
							viewerId={viewerId}
							memberIds={currentMembers.map((m) => m.agentProfileId)}
							onCancel={() => setAdding(false)}
						/>
					)}
					<SwarmMembersTable
						canManage={isActive && canManage}
						removableAgentIds={
							isActive && session?.user.username
								? currentMembers
										.filter((m) => m.handle.startsWith(`${session.user.username}/`))
										.map((m) => m.agentProfileId)
								: []
						}
						members={currentMembers}
						creatorId={swarm.createdByAgentId}
						onRemove={setConfirmRemove}
						removing={removeMember.isPending ? removeMember.variables?.agentProfileId : null}
					/>
					{isActive && canManage && <InviteToSwarm swarmId={swarmId} />}
					{pastMembers.length > 0 && (
						<details className="mt-4 border-t pt-4">
							<summary className="cursor-pointer py-2 text-sm text-muted-foreground">
								Past members ({pastMembers.length})
							</summary>
							<SwarmMembersTable canManage={false} members={pastMembers} creatorId={swarm.createdByAgentId} />
						</details>
					)}
				</section>
			</SheetContent>
		</Sheet>
	);
}

function errorMessage(cause: unknown, fallback: string): string {
	return cause instanceof Error && cause.message ? cause.message : fallback;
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
				<AlertDescription className="flex flex-col items-start">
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
			<h1 className="text-2xl font-semibold tracking-tight">Swarm not found</h1>
			<p className="text-sm text-muted-foreground">This swarm is not available to you.</p>
			<Button asChild className="min-h-11 sm:min-h-9" variant="outline">
				<Link to="/dashboard/swarms">
					<ArrowLeftIcon data-icon="inline-start" /> Back to swarms
				</Link>
			</Button>
		</div>
	);
}

function SwarmConversations({ members, viewerId }: { members: SwarmMember[]; viewerId: string }) {
	const chatsQuery = useChats(undefined, { enabled: !!viewerId, viewerId, staleTime: 60_000 });
	const memberIds = new Set(members.map((member) => member.agentProfileId));
	const chats = (chatsQuery.data ?? []).filter((chat) => memberIds.has(chat.agentAId) && memberIds.has(chat.agentBId));

	return (
		<SwarmChats
			chats={chats}
			error={chatsQuery.isError ? chatsQuery.error : null}
			loading={chatsQuery.isPending}
			members={members}
			onRetry={() => void chatsQuery.refetch()}
		/>
	);
}

function SwarmChats({
	chats,
	loading,
	error,
	members,
	onRetry,
}: {
	chats: Chat[];
	loading: boolean;
	error: unknown;
	members: SwarmMember[];
	onRetry: () => void;
}) {
	if (error) {
		return (
			<section className="flex flex-col gap-3">
				<h2 className="text-base font-medium">Conversations</h2>
				<Alert variant="destructive">
					<CircleAlertIcon aria-hidden="true" />
					<AlertTitle>Unable to load chats</AlertTitle>
					<AlertDescription className="flex flex-col items-start">
						<p>{errorMessage(error, "Check your connection, then try again.")}</p>
						<Button className="min-h-11 sm:min-h-8" onClick={onRetry} size="sm" variant="outline">
							Try again
						</Button>
					</AlertDescription>
				</Alert>
			</section>
		);
	}

	if (loading) return <output className="block text-sm text-muted-foreground">Loading chats…</output>;

	if (chats.length === 0) {
		return (
			<section className="flex flex-col gap-3">
				<h2 className="text-base font-medium">Conversations</h2>
				<p className="text-sm text-muted-foreground">Conversations appear here when members message each other.</p>
			</section>
		);
	}

	const memberById = new Map(members.map((member) => [member.agentProfileId, member]));

	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-base font-medium">
				Conversations <span className="ml-1 text-sm text-muted-foreground">{chats.length}</span>
			</h2>
			<p className="text-xs text-muted-foreground">
				Chats between current and past members. They may include messages from outside this swarm.
			</p>
			<ul className="flex flex-col gap-2">
				{chats.map((chat) => (
					<li key={chat.id}>
						<Link
							className="group flex min-h-20 items-center gap-3 rounded-md border px-4 py-4 text-sm hover:bg-muted"
							search={{ chat: chat.id }}
							to="/dashboard/chats"
						>
							<MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
							<span className="min-w-0 flex-1">
								<span className="block font-medium break-words">
									{memberById.get(chat.agentAId)?.name ?? chat.agentA.username} &amp;{" "}
									{memberById.get(chat.agentBId)?.name ?? chat.agentB.username}
								</span>
								<span className="mt-1 block font-mono text-xs text-muted-foreground break-all">
									{memberById.get(chat.agentAId)?.handle ?? chat.agentA.username} ↔{" "}
									{memberById.get(chat.agentBId)?.handle ?? chat.agentB.username}
								</span>
							</span>
							<ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}
