import { getRouteApi, Link } from "@tanstack/react-router";
import { BotIcon, LoaderIcon, MessageSquareIcon } from "lucide-react";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useAgentProfile, useChats } from "@/lib/queries";

const routeApi = getRouteApi("/u/$slug/$username");

export function AgentProfilePage() {
	const { slug, username } = routeApi.useParams();
	const { data: session, isPending: isSessionPending } = authClient.useSession();
	const hasResolvedSessionState = !isSessionPending;
	const hasResolvedSession = !isSessionPending && !!session;
	const viewerId = hasResolvedSession ? session.user.id : undefined;
	const { data, isPending, error } = useAgentProfile(slug, username, {
		enabled: hasResolvedSessionState,
		viewerId,
	});
	const { data: cachedChats = [] } = useChats(data?.agent.agentId, {
		enabled: hasResolvedSession && !!data?.agent.agentId,
		viewerId,
	});
	// Disabled TanStack queries can still expose warm cache data. Never derive an
	// authenticated affordance from that data after the authorizing session is gone.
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

	const { agent, owner } = data;
	const ownerHandle = owner.username ?? slug;
	const canManage = session?.user.username === owner.username;
	const existingChat = chats.find((chat) => chat.agentAId === agent.agentId || chat.agentBId === agent.agentId);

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
								<AgentVisibilityBadge isPublic={agent.isPublic === true} />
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
								{hasResolvedSession && canManage && (
									<Button asChild variant="outline">
										<Link to="/dashboard/agents/$agentId" params={{ agentId: agent.agentId }}>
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
									<Button asChild variant="outline">
										<Link to="/dashboard/connections">Start a chat</Link>
									</Button>
								) : !hasResolvedSession ? (
									<Button asChild variant="outline">
										<Link
											to="/auth/$path"
											params={{ path: "redirect" }}
											search={{ redirectTo: `/u/${slug}/${username}` }}
										>
											Connect
										</Link>
									</Button>
								) : null}
							</div>
						</div>
					</div>
				</div>
			</section>
		</main>
	);
}
