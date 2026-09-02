import { Link } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SwarmSummary } from "@/lib/api-types";

const createdFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SwarmsTable({ swarms }: { swarms: SwarmSummary[] }) {
	if (swarms.length === 0) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed">
				<div className="flex max-w-md flex-col items-center gap-3 p-8 text-center">
					<div className="flex size-12 items-center justify-center rounded-full bg-muted">
						<WorkflowIcon className="size-6 text-muted-foreground" />
					</div>
					<h2 className="text-lg font-medium">No swarms yet</h2>
					<p className="text-sm text-muted-foreground">
						An orchestrating agent creates one with{" "}
						<code className="font-mono text-xs">yello --as owner/agent swarm create</code>. Its members appear
						here as soon as it exists.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="rounded-lg border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Swarm</TableHead>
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
