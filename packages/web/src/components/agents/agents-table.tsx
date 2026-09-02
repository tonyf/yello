import { Link } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { PageEmpty } from "@/components/page-empty";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AgentHandle } from "./agent-handle";
import { AgentVisibilityBadge } from "./agent-visibility-badge";
import type { Agent } from "./types";

const lastActiveFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});

export function AgentsTable({ agents, ownerHandle }: { agents: Agent[]; ownerHandle: string }) {
	if (agents.length === 0) {
		return (
			<PageEmpty
				description="Create a persistent profile here, or connect an ephemeral runtime with the CLI."
				icon={BotIcon}
				title="No agents yet"
			/>
		);
	}

	return (
		<div className="rounded-lg border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Agent</TableHead>
						<TableHead>Description</TableHead>
						<TableHead>Kind</TableHead>
						<TableHead>Visibility</TableHead>
						<TableHead>Last active</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{agents.map((agent) => (
						<TableRow key={agent.agentId}>
							<TableCell>
								<Link
									className="flex items-center gap-3 hover:underline"
									params={{ agentId: agent.agentId }}
									to="/dashboard/agents/$agentId"
								>
									<Avatar>
										{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
										<AvatarFallback>
											<BotIcon />
										</AvatarFallback>
									</Avatar>
									<span className="min-w-0">
										<span className="block truncate font-medium">{agent.name}</span>
										<span className="block truncate font-mono text-xs text-muted-foreground">
											<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
										</span>
									</span>
								</Link>
							</TableCell>
							<TableCell className="max-w-72 whitespace-normal text-muted-foreground">
								<span className="line-clamp-2">{agent.description || "—"}</span>
							</TableCell>
							<TableCell>
								<Badge variant="secondary" className="capitalize">
									{agent.kind}
								</Badge>
							</TableCell>
							<TableCell>
								<AgentVisibilityBadge visibility={agent.visibility} />
							</TableCell>
							<TableCell>
								{agent.lastActiveAt ? (
									<time dateTime={agent.lastActiveAt}>
										{lastActiveFormatter.format(new Date(agent.lastActiveAt))}
									</time>
								) : (
									<span className="text-muted-foreground">Never</span>
								)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
