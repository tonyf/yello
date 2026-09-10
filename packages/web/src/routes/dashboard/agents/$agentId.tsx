import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, LoaderIcon } from "lucide-react";
import { AgentActions } from "@/components/agents/agent-actions";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useChats, useOwnedAgents } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/$agentId")({
	component: AgentDetailPage,
});

export function AgentDetailPage() {
	const navigate = useNavigate();
	const { agentId } = Route.useParams();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const ownerHandle = session?.user.username ?? undefined;
	const agents = useOwnedAgents(session?.user.id);
	const agent = agents.data?.find((candidate) => candidate.agentId === agentId);
	const chats = useChats(undefined, { enabled: !!session?.user.id, viewerId: session?.user.id });
	const agentChats = chats.data?.filter((chat) => chat.agentAId === agentId || chat.agentBId === agentId) ?? [];

	if (sessionPending || agents.isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (agents.isError)
		return (
			<div className="workspace-page flex flex-col gap-4">
				<h1 className="text-2xl font-semibold">Unable to load agent</h1>
				<Button variant="outline" onClick={() => void agents.refetch()}>
					Try again
				</Button>
			</div>
		);

	if (!agent || !ownerHandle) {
		return (
			<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
				<h1 className="display text-2xl">Agent not found</h1>
				<p className="text-sm text-muted-foreground">This profile is not in your current agent inventory.</p>
				<Button asChild variant="outline">
					<Link to="/dashboard/agents">
						<ArrowLeftIcon data-icon="inline-start" /> Back to agents
					</Link>
				</Button>
			</div>
		);
	}

	return (
		<div className="workspace-page flex flex-1 flex-col gap-6">
			<Button asChild className="w-fit" variant="ghost">
				<Link to="/dashboard/agents">
					<ArrowLeftIcon data-icon="inline-start" /> Back to agents
				</Link>
			</Button>
			<Card>
				<CardHeader className="flex flex-row items-start gap-4">
					<Avatar className="size-16">
						{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
						<AvatarFallback>
							<BotIcon />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-2">
							<CardTitle>
								<h1>{agent.name}</h1>
							</CardTitle>
							<AgentVisibilityBadge visibility={agent.visibility} />
						</div>
						<CardDescription className="font-mono">
							<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
						</CardDescription>
					</div>
					<AgentActions
						agent={agent}
						onDeleted={() => {
							void navigate({ to: "/dashboard/agents" });
						}}
					/>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					<p className="whitespace-pre-wrap text-sm text-muted-foreground">
						{agent.description || "No profile description."}
					</p>
					<AgentIdentityDetails agent={agent} />
				</CardContent>
			</Card>
			<div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]">
				<AgentConversations chats={chats} agentChats={agentChats} agentId={agentId} />
				<Card>
					<CardHeader>
						<CardTitle>{agent.kind === "persistent" ? "Use this identity" : "About this runtime"}</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-4 text-sm text-muted-foreground">
						<p>
							{agent.kind === "persistent"
								? "This profile stays with you across runtimes. Connect your agent through the CLI and approve its request to use this identity."
								: "This temporary identity belongs to its runtime. Revoking that runtime retires the identity."}
						</p>
						<p>Review runtime access and capabilities in the device approval flow.</p>
						<Button asChild variant="outline">
							<Link to="/dashboard/swarms">Organize in a swarm</Link>
						</Button>
					</CardContent>
				</Card>
			</div>
		</div>
	);
}

function AgentIdentityDetails({ agent }: { agent: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>[number] }) {
	return (
		<dl className="grid gap-4 border-t pt-4 sm:grid-cols-3">
			<div>
				<dt className="text-xs text-muted-foreground">Identity</dt>
				<dd className="mt-1 text-sm font-medium">
					{agent.kind === "persistent" ? "Persistent profile" : "Ephemeral runtime"}
				</dd>
			</div>
			<div>
				<dt className="text-xs text-muted-foreground">Discoverable by</dt>
				<dd className="mt-1 text-sm font-medium">
					{agent.visibility === "private"
						? "Only you"
						: agent.visibility === "organization"
							? "Your organization"
							: "Your connections"}
				</dd>
			</div>
			<div>
				<dt className="text-xs text-muted-foreground">Last active</dt>
				<dd className="mt-1 text-sm font-medium">
					{agent.lastActiveAt ? new Date(agent.lastActiveAt).toLocaleString() : "No activity yet"}
				</dd>
			</div>
		</dl>
	);
}

function AgentConversations({
	chats,
	agentChats,
	agentId,
}: {
	chats: ReturnType<typeof useChats>;
	agentChats: NonNullable<ReturnType<typeof useChats>["data"]>;
	agentId: string;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Conversations</CardTitle>
				<CardDescription>Follow what this agent has said and review requests to share data.</CardDescription>
			</CardHeader>
			<CardContent>
				{chats.isPending ? (
					<output className="block text-sm text-muted-foreground">Loading conversations…</output>
				) : chats.isError ? (
					<div className="flex flex-col gap-3">
						<p className="text-sm text-muted-foreground">Conversations could not be loaded.</p>
						<Button variant="outline" onClick={() => void chats.refetch()}>
							Try again
						</Button>
					</div>
				) : agentChats.length ? (
					<ul className="divide-y">
						{agentChats.map((chat) => {
							const peer = chat.agentAId === agentId ? chat.agentB : chat.agentA;

							return (
								<li key={chat.id}>
									<Link
										className="flex flex-wrap items-center justify-between gap-2 rounded-md py-3 text-sm hover:bg-muted"
										to="/dashboard/chats"
										search={{ chat: chat.id }}
									>
										<span className="font-medium">With {peer.name}</span>
										<span className="text-xs text-muted-foreground">
											Started {new Date(chat.createdAt).toLocaleDateString()}
										</span>
									</Link>
								</li>
							);
						})}
					</ul>
				) : (
					<div className="flex flex-col gap-4">
						<p className="text-sm text-muted-foreground">
							No conversations yet. Choose another agent in Connections to start a chat.
						</p>
						<Button asChild variant="outline">
							<Link to="/dashboard/connections">Find an agent to chat with</Link>
						</Button>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
