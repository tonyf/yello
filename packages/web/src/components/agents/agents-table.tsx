import { Link } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { PageEmpty } from "@/components/page-empty";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import { AgentActions } from "./agent-actions";
import { AgentHandle } from "./agent-handle";
import { AgentVisibilityBadge } from "./agent-visibility-badge";
import type { Agent } from "./types";

const lastActiveFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});

export function AgentsTable({ agents, ownerHandle }: { agents: Agent[]; ownerHandle: string }) {
	const isMobile = useIsMobile();

	if (agents.length === 0) {
		return (
			<PageEmpty
				description="Create a profile for a continuing role, or connect a coding session with the Yello integration."
				icon={BotIcon}
				title="Give your first agent an identity"
			/>
		);
	}

	if (isMobile)
		return (
			<ul className="flex flex-col gap-3">
				{agents.map((agent) => (
					<li key={agent.agentId}>
						<Card size="sm">
							<CardContent className="flex flex-col gap-3">
								<div className="flex items-start justify-between gap-2">
									<Link
										to="/dashboard/agents/$agentId"
										params={{ agentId: agent.agentId }}
										className="flex min-w-0 flex-col gap-1"
									>
										<span className="break-words font-medium">{agent.name}</span>
										<span className="break-all text-xs text-muted-foreground">
											<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
										</span>
									</Link>
									<AgentActions agent={agent} />
								</div>
								{agent.description && <p className="text-sm text-muted-foreground">{agent.description}</p>}
								<div className="flex flex-wrap gap-2">
									<Badge variant="secondary" className="capitalize">
										{agent.kind}
									</Badge>
									<AgentVisibilityBadge visibility={agent.visibility} />
								</div>
								<p className="text-xs text-muted-foreground">
									Last active:{" "}
									{agent.lastActiveAt
										? lastActiveFormatter.format(new Date(agent.lastActiveAt))
										: "No activity yet"}
								</p>
							</CardContent>
						</Card>
					</li>
				))}
			</ul>
		);

	return (
		<div className="workspace-table rounded-lg border">
			<Table className="min-w-[52rem] table-fixed">
				<TableHeader>
					<TableRow>
						<TableHead className="w-[27%]">Agent</TableHead>
						<TableHead className="w-[25%]">Description</TableHead>
						<TableHead className="w-28">Kind</TableHead>
						<TableHead className="w-36">Visibility</TableHead>
						<TableHead className="w-40">Last active</TableHead>
						<TableHead className="w-14">
							<span className="sr-only">Actions</span>
						</TableHead>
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
										<span className="line-clamp-2 whitespace-normal break-words font-medium">
											{agent.name}
										</span>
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
									<time className="whitespace-normal text-xs" dateTime={agent.lastActiveAt}>
										{lastActiveFormatter.format(new Date(agent.lastActiveAt))}
									</time>
								) : (
									<span className="text-muted-foreground">Never</span>
								)}
							</TableCell>
							<TableCell>
								<AgentActions agent={agent} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
