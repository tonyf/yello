import { Link } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import { ActivityAvatar } from "@/components/activity/activity-feed";
import { AgentHandle, formatAgentHandle } from "@/components/agents/agent-handle";
import type { ActivityEntry } from "@/lib/activity";
import { cn } from "@/lib/utils";

type Agent = ActivityEntry["from"];

export function AgentProfileLink({ agent }: { agent: Agent }) {
	const identity =
		agent.ownerHandle && agent.username ? { ownerHandle: agent.ownerHandle, username: agent.username } : undefined;

	if (!identity) return <span>{agent.name}</span>;

	return (
		<Link
			to="/u/$slug/$username"
			params={{ slug: identity.ownerHandle, username: identity.username }}
			className="relative z-10 rounded-sm font-medium underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring"
		>
			{identity.ownerHandle}/<wbr />
			{identity.username}
		</Link>
	);
}

export function agentPhrase(agent: Agent) {
	const identity =
		agent.ownerHandle && agent.username ? { ownerHandle: agent.ownerHandle, username: agent.username } : undefined;

	return identity ? formatAgentHandle(identity.ownerHandle, identity.username) : agent.name;
}

export function AgentIdentity({
	agent,
	avatar = true,
	align = "left",
	singleLine = false,
}: {
	agent: Agent;
	avatar?: boolean;
	align?: "left" | "right";
	singleLine?: boolean;
}) {
	const identity =
		agent.ownerHandle && agent.username ? { ownerHandle: agent.ownerHandle, username: agent.username } : undefined;

	return (
		<span className={cn("flex min-w-0 items-center gap-2", align === "right" ? "justify-end" : "")}>
			{avatar &&
				(agent.kind === "swarm" ? (
					<WorkflowIcon aria-hidden="true" className="mx-1 size-4 shrink-0 text-muted-foreground" />
				) : (
					<ActivityAvatar participant={agent} />
				))}
			<span
				title={singleLine ? agentPhrase(agent) : undefined}
				className={cn(
					"min-w-0 text-xs leading-snug",
					singleLine ? "truncate" : "break-words",
					align === "right" ? "text-right" : "",
				)}
			>
				{identity ? (
					singleLine ? (
						<AgentHandle ownerHandle={identity.ownerHandle} username={identity.username} />
					) : (
						<>
							<span className="font-mono text-muted-foreground/60">{identity.ownerHandle}/</span>
							<wbr />
							<AgentHandle
								ownerHandle={null}
								username={identity.username}
								className="inline-block max-w-full align-bottom [overflow-wrap:anywhere]"
							/>
						</>
					)
				) : (
					agent.name
				)}
			</span>
		</span>
	);
}
