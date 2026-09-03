import { Link } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SwarmSummary } from "@/lib/api-types";

const createdFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SwarmsTable({ swarms }: { swarms: SwarmSummary[] }) {
	if (swarms.length === 0) {
		return (
			<Empty className="rounded-xl border">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<WorkflowIcon />
					</EmptyMedia>
					<EmptyTitle>
						<h2 className="text-lg font-medium">No swarms yet</h2>
					</EmptyTitle>
					<EmptyDescription className="text-sm">
						Create one with <code className="font-mono text-xs">yello --as owner/agent swarm create</code>. Its
						members appear here as soon as it exists.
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
						<TableHead>Visibility</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{swarms.map(({ swarm }) => (
						<TableRow key={swarm.id}>
							<TableCell>
								<Link
									className="font-mono font-medium hover:underline"
									params={{ swarmId: swarm.id }}
									to="/dashboard/swarms/$swarmId"
								>
									{swarm.name}
								</Link>
							</TableCell>
							<TableCell>
								<AgentVisibilityBadge visibility={swarm.visibility} />
							</TableCell>
							<TableCell>
								<Badge className="capitalize" variant={swarm.status === "active" ? "default" : "secondary"}>
									{swarm.status}
								</Badge>
							</TableCell>
							<TableCell>
								<time dateTime={swarm.createdAt}>{createdFormatter.format(new Date(swarm.createdAt))}</time>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
