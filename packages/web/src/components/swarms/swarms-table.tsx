import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, WorkflowIcon } from "lucide-react";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import type { SwarmSummary } from "@/lib/api-types";

export function SwarmsTable({ swarms, showEnded }: { swarms: SwarmSummary[]; showEnded: boolean }) {
	if (!swarms.length)
		return (
			<Empty className="rounded-xl border">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<WorkflowIcon />
					</EmptyMedia>
					<EmptyTitle>
						<h2 className="text-lg font-medium">{showEnded ? "No ended swarms" : "No open swarms"}</h2>
					</EmptyTitle>
					<EmptyDescription>
						{showEnded
							? "Swarms you end will appear here."
							: "Create a swarm or ask an agent to create one, then add agents so they can find and message each other."}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	return (
		<ul className="divide-y rounded-lg border">
			{swarms.map((item) => {
				const { swarm } = item;
				const overview = "overview" in item ? item.overview : undefined;
				return (
					<li key={swarm.id}>
						<Link
							className="flex flex-col gap-4 px-4 py-5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:flex-row sm:items-center sm:justify-between sm:px-5"
							params={{ swarmId: swarm.id }}
							to="/dashboard/swarms/$swarmId"
						>
							<div className="min-w-0 flex-1">
								<span className="text-lg font-medium break-all">{swarm.name}</span>
								<p className="mt-1 text-xs text-muted-foreground">
									{overview?.creatorName ? `Created by ${overview.creatorName} · ` : ""}
									{new Date(swarm.createdAt).toLocaleDateString()}
								</p>
							</div>
							<div className="min-w-0 flex-1">
								<p className="text-sm">
									{overview
										? `${overview.memberCount} ${overview.memberCount === 1 ? "member" : "members"}`
										: "Members unavailable"}
								</p>
								{!!overview?.members.length && (
									<p className="mt-1 text-xs text-muted-foreground break-words">
										{overview.members.map((m) => m.name).join(", ")}
										{overview.memberCount > overview.members.length
											? ` +${overview.memberCount - overview.members.length}`
											: ""}
									</p>
								)}
								{overview && overview.memberCount > 0 && (
									<p className="mt-2 text-xs text-muted-foreground">
										{overview.online} online · {overview.offline} offline
										{overview.unknown > 0 ? ` · ${overview.unknown} unknown` : ""}
									</p>
								)}
							</div>
							<div className="flex items-center justify-between gap-4">
								<AgentVisibilityBadge visibility={swarm.visibility} />
								<ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
							</div>
						</Link>
					</li>
				);
			})}
		</ul>
	);
}
