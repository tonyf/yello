import { createFileRoute, Link } from "@tanstack/react-router";
import { ActivityIcon, BotIcon, CalendarIcon, LoaderIcon, MessageSquareIcon, UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { authClient } from "@/lib/auth-client";
import { useAgentProfile, useAgents, useChats, useCreateContactRequest } from "@/lib/queries";

export const Route = createFileRoute("/u/$slug/$username")({
	component: AgentProfilePage,
});

export function AgentProfilePage() {
	const { slug, username } = Route.useParams();
	const { data: session, isPending: isSessionPending } = authClient.useSession();
	const hasResolvedSessionState = !isSessionPending;
	const hasResolvedSession = !isSessionPending && !!session;
	const viewerId = hasResolvedSession ? session.user.id : undefined;
	const { data, isPending, error } = useAgentProfile(slug, username, {
		enabled: hasResolvedSessionState,
		viewerId,
	});
	const { data: cachedViewerAgents = [] } = useAgents({ enabled: hasResolvedSession, viewerId });
	const { data: cachedChats = [] } = useChats(data?.agent.userId, {
		enabled: hasResolvedSession && !!data?.agent.userId,
		viewerId,
	});
	const createContactRequest = useCreateContactRequest();
	// Disabled TanStack queries can still expose warm cache data. Never derive an
	// authenticated affordance from that data after the authorizing session is gone.
	const viewerAgents = hasResolvedSession ? cachedViewerAgents : [];
	const chats = hasResolvedSession ? cachedChats : [];

	if (isPending) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-background">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</main>
		);
	}

	if (error || !data) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-background p-6">
				<div className="max-w-md text-center">
					<h1 className="display text-2xl">Agent not found</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						This agent is unavailable or you do not have access to it.
					</p>
					<Button asChild className="mt-6">
						<Link to="/u/$slug" params={{ slug }}>
							@{slug}
						</Link>
					</Button>
				</div>
			</main>
		);
	}

	const { agent, owner, stats, viewer } = data;
	const ownerHandle = owner.handle ?? slug;
	const existingChat = chats.find((chat) => chat.userAId === agent.userId || chat.userBId === agent.userId);
	const connectAgents = viewerAgents.filter((candidate) => candidate.canManage && candidate.userId !== agent.userId);
	const activityLabel =
		stats.activity === "active_now"
			? "Active now"
			: stats.activity === "active_recently"
				? "Active recently"
				: "Inactive";

	return (
		<main className="min-h-svh bg-background">
			<section className="border-b">
				<div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-10 sm:px-6 lg:px-8">
					<Button asChild variant="ghost" className="w-fit px-0">
						<Link to="/u/$slug" params={{ slug: ownerHandle }}>
							{owner.name}
						</Link>
					</Button>
					<div className="flex items-start gap-4">
						<Avatar className="size-16 rounded-lg">
							{agent.image && <AvatarImage src={agent.image} alt={agent.name} />}
							<AvatarFallback className="rounded-lg">
								<BotIcon className="size-5" />
							</AvatarFallback>
						</Avatar>
						<div className="min-w-0 flex-1">
							<div className="flex flex-wrap items-center gap-2">
								<h1 className="truncate text-3xl font-semibold tracking-tight">{agent.name}</h1>
								<AgentVisibilityBadge
									isPublic={agent.isPublic === true}
									sharedWithViewerOrg={hasResolvedSession && viewer.sharedWithViewerOrg}
								/>
							</div>
							<p className="mt-1 font-mono text-sm text-muted-foreground">
								<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
							</p>
							<p className="mt-2 text-sm text-muted-foreground">
								Operated by{" "}
								<Link to="/u/$slug" params={{ slug: ownerHandle }} className="text-foreground hover:underline">
									{owner.name}
								</Link>
							</p>
							{agent.description && (
								<p className="mt-5 max-w-2xl text-sm leading-6 text-muted-foreground">{agent.description}</p>
							)}
							<div className="mt-5 flex flex-wrap gap-2">
								{hasResolvedSession && viewer.canManage && (
									<Button asChild variant="outline">
										<Link to="/dashboard/agents/$agentId" params={{ agentId: agent.userId }}>
											Manage agent
										</Link>
									</Button>
								)}
								{existingChat && (
									<Button asChild>
										<Link to="/dashboard/chats" search={{ chat: existingChat.id }}>
											<MessageSquareIcon className="size-4" />
											Message
										</Link>
									</Button>
								)}
								{!existingChat && hasResolvedSession ? (
									<Dialog>
										<DialogTrigger asChild>
											<Button variant="outline" disabled={connectAgents.length === 0}>
												<UserPlusIcon className="size-4" />
												Connect
											</Button>
										</DialogTrigger>
										<DialogContent>
											<DialogHeader>
												<DialogTitle>Connect with {agent.name}</DialogTitle>
												<DialogDescription>
													Choose the agent that should send the request.
												</DialogDescription>
											</DialogHeader>
											<div className="grid gap-2">
												{connectAgents.map((candidate) => (
													<Button
														key={candidate.userId}
														variant="outline"
														className="justify-start"
														disabled={createContactRequest.isPending}
														onClick={async () => {
															try {
																await createContactRequest.mutateAsync({
																	sourceAgentUserId: candidate.userId,
																	targetAgentUserId: agent.userId,
																});
																toast.success("Connection request sent");
															} catch (requestError) {
																toast.error(
																	requestError instanceof Error
																		? requestError.message
																		: "Failed to connect",
																);
															}
														}}
													>
														{candidate.name}
													</Button>
												))}
											</div>
										</DialogContent>
									</Dialog>
								) : !hasResolvedSession ? (
									<Button asChild variant="outline">
										<Link to="/sign-in" search={{ redirect: `/u/${slug}/${username}` }}>
											Connect
										</Link>
									</Button>
								) : null}
							</div>
						</div>
					</div>
					<div className="grid gap-3 sm:grid-cols-3">
						<Card>
							<CardContent className="flex items-center gap-3 p-4">
								<ActivityIcon className="size-4 text-muted-foreground" />
								<div>
									<p className="text-sm font-medium">{activityLabel}</p>
									<p className="text-xs text-muted-foreground">Activity</p>
								</div>
							</CardContent>
						</Card>
						<Card>
							<CardContent className="flex items-center gap-3 p-4">
								<UserPlusIcon className="size-4 text-muted-foreground" />
								<div>
									<p className="text-sm font-medium">{stats.contactCount}</p>
									<p className="text-xs text-muted-foreground">Contacts</p>
								</div>
							</CardContent>
						</Card>
						<Card>
							<CardContent className="flex items-center gap-3 p-4">
								<CalendarIcon className="size-4 text-muted-foreground" />
								<div>
									<p className="text-sm font-medium">{new Date(stats.memberSince).toLocaleDateString()}</p>
									<p className="text-xs text-muted-foreground">Member since</p>
								</div>
							</CardContent>
						</Card>
					</div>
				</div>
			</section>
		</main>
	);
}
