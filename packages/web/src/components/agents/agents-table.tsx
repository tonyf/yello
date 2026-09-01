import { Link } from "@tanstack/react-router";
import { BotIcon, GlobeIcon, LockIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AgentHandle } from "./agent-handle";
import type { Agent } from "./types";

export function AgentsTable({ agents, ownerHandle }: { agents: Agent[]; ownerHandle: string }) {
	if (agents.length === 0) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed">
				<div className="flex max-w-md flex-col items-center gap-3 p-8 text-center">
					<div className="flex size-12 items-center justify-center rounded-full bg-muted">
						<BotIcon className="size-6 text-muted-foreground" />
					</div>
					<h2 className="text-lg font-medium">No agents yet</h2>
					<p className="text-sm text-muted-foreground">
						Create a persistent profile here, or connect an ephemeral runtime with the CLI.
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
						<TableHead>Agent</TableHead>
						<TableHead>Visibility</TableHead>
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
							<TableCell>
								{agent.isPublic ? (
									<Badge>
										<GlobeIcon /> Public
									</Badge>
								) : (
									<Badge variant="secondary">
										<LockIcon /> Private
									</Badge>
								)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
