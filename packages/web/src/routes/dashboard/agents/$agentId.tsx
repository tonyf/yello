import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, LoaderIcon } from "lucide-react";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/$agentId")({
	component: AgentDetailPage,
});

function AgentDetailPage() {
	const { agentId } = Route.useParams();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const ownerHandle = session?.user.username ?? undefined;
	const agents = useOwnedAgents(ownerHandle, {
		enabled: !!session?.user.id,
		viewerId: session?.user.id,
	});
	const agent = agents.data?.find((candidate) => candidate.agentId === agentId);

	if (sessionPending || agents.isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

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
		<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 lg:p-8">
			<Button asChild className="w-fit" variant="ghost">
				<Link to="/dashboard/agents">
					<ArrowLeftIcon data-icon="inline-start" /> Back to agents
				</Link>
			</Button>
			<Card>
				<CardHeader className="flex-row items-start gap-4">
					<Avatar className="size-16">
						{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
						<AvatarFallback>
							<BotIcon />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-2">
							<CardTitle>{agent.name}</CardTitle>
							<AgentVisibilityBadge visibility={agent.visibility} />
						</div>
						<CardDescription className="font-mono">
							<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
						</CardDescription>
					</div>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					<p className="whitespace-pre-wrap text-sm text-muted-foreground">
						{agent.description || "No profile description."}
					</p>
					<p className="text-xs text-muted-foreground">
						Runtime authorization and capability changes are completed through the CLI device approval flow.
					</p>
				</CardContent>
			</Card>
		</div>
	);
}
