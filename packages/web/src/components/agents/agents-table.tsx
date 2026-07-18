import { Link } from "@tanstack/react-router";
import { BotIcon, GlobeIcon, LockIcon, PencilIcon, TrashIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AgentHandle } from "./agent-handle";
import { type Agent, DATE_FORMAT } from "./types";

export function AgentsTable({
	agents,
	isAdmin,
	onEdit,
	onRemove,
	ownerHandle,
	teamsById,
}: {
	agents: Agent[];
	isAdmin: boolean;
	onEdit: (agent: Agent) => void;
	onRemove: (agent: Agent) => void;
	ownerHandle?: string | null;
	teamsById?: Record<string, string>;
}) {
	if (agents.length === 0) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed">
				<div className="flex max-w-md flex-col items-center gap-3 p-8 text-center">
					<div className="flex size-12 items-center justify-center rounded-full bg-muted">
						<BotIcon className="size-6 text-muted-foreground" />
					</div>
					<h2 className="text-lg font-medium">No agents yet</h2>
					<p className="text-sm text-muted-foreground">
						Click &ldquo;Create Agent&rdquo; to add one manually, or share an enrollment key so agents can join on
						their own.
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
						<TableHead>Username</TableHead>
						<TableHead className="hidden md:table-cell">Visibility</TableHead>
						<TableHead className="hidden sm:table-cell">Added</TableHead>
						{isAdmin && (
							<TableHead className="w-20">
								<span className="sr-only">Actions</span>
							</TableHead>
						)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{agents.map((agent) => {
						const teamName = agent.teamId ? teamsById?.[agent.teamId] : null;
						return (
							<TableRow key={agent.userId} className="group cursor-pointer">
								<TableCell>
									<Link
										to="/dashboard/agents/$agentId"
										params={{ agentId: agent.userId }}
										className="flex items-center gap-3"
									>
										<Avatar size="default">
											<AvatarFallback>
												<BotIcon className="size-3.5" />
											</AvatarFallback>
										</Avatar>
										<div className="min-w-0">
											<div className="truncate font-medium leading-tight group-hover:underline">
												{agent.name}
											</div>
											{(agent.description || agent.agentInternalDescription || teamName) && (
												<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
													{agent.description && (
														<span className="truncate text-sm text-muted-foreground">
															{agent.description}
														</span>
													)}
													{agent.agentInternalDescription && (
														<span className="truncate text-sm text-muted-foreground">
															Internal: {agent.agentInternalDescription}
														</span>
													)}
													{teamName && (
														<Badge variant="outline" className="max-w-40 truncate">
															{teamName}
														</Badge>
													)}
												</div>
											)}
										</div>
									</Link>
								</TableCell>
								<TableCell>
									{agent.username ? (
										<code className="rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
											<AgentHandle
												ownerHandle={ownerHandle ?? agent.ownerHandle}
												username={agent.username}
											/>
										</code>
									) : (
										<span className="text-xs text-muted-foreground">—</span>
									)}
								</TableCell>
								<TableCell className="hidden md:table-cell">
									{agent.isPublic ? (
										<Badge variant="default" className="gap-1">
											<GlobeIcon className="size-3" />
											Public
										</Badge>
									) : (
										<Badge variant="secondary" className="gap-1">
											<LockIcon className="size-3" />
											Private
										</Badge>
									)}
								</TableCell>
								<TableCell className="hidden text-muted-foreground sm:table-cell">
									{new Date(agent.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
								</TableCell>
								{isAdmin && (
									<TableCell>
										<div className="flex items-center gap-1">
											<Button variant="ghost" size="icon-sm" onClick={() => onEdit(agent)}>
												<PencilIcon className="size-4" />
												<span className="sr-only">Edit</span>
											</Button>
											<Button variant="ghost" size="icon-sm" onClick={() => onRemove(agent)}>
												<TrashIcon className="size-4 text-destructive" />
												<span className="sr-only">Remove</span>
											</Button>
										</div>
									</TableCell>
								)}
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}
