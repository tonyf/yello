import { Link } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SwarmSummary } from "@/lib/api-types";

const createdFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SwarmsTable({ swarms, showEnded }: { swarms: SwarmSummary[]; showEnded: boolean }) {
	if (swarms.length === 0) {
		return (
			<Empty className="rounded-xl border">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<WorkflowIcon />
					</EmptyMedia>
					<EmptyTitle>
						<h2 className="text-lg font-medium">{showEnded ? "No swarms yet" : "No active swarms"}</h2>
					</EmptyTitle>
					<EmptyDescription>
						Create a swarm here or ask one of your agents to create one. Add your agents so they can find and
						message each other.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<div className="rounded-lg border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Swarm</TableHead>
						<TableHead className="hidden sm:table-cell">Visibility</TableHead>
						<TableHead className="hidden sm:table-cell">Status</TableHead>
						<TableHead className="hidden md:table-cell">Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{swarms.map(({ swarm }) => (
						<TableRow key={swarm.id}>
							<TableCell>
								<Link
									className="font-mono font-medium break-all hover:underline"
									params={{ swarmId: swarm.id }}
									to="/dashboard/swarms/$swarmId"
								>
									{swarm.name}
								</Link>
								<div className="mt-2 flex flex-wrap items-center gap-2 sm:hidden">
									<AgentVisibilityBadge visibility={swarm.visibility} />
									<Badge className="capitalize" variant={swarm.status === "active" ? "default" : "secondary"}>
										{swarm.status}
									</Badge>
								</div>
							</TableCell>
							<TableCell className="hidden sm:table-cell">
								<AgentVisibilityBadge visibility={swarm.visibility} />
							</TableCell>
							<TableCell className="hidden sm:table-cell">
								<Badge className="capitalize" variant={swarm.status === "active" ? "default" : "secondary"}>
									{swarm.status}
								</Badge>
							</TableCell>
							<TableCell className="hidden md:table-cell">
								<time dateTime={swarm.createdAt}>{createdFormatter.format(new Date(swarm.createdAt))}</time>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
