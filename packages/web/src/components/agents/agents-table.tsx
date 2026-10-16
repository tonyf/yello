import { Link } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { useRef } from "react";
import { PageEmpty } from "@/components/page-empty";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemHeader } from "@/components/ui/item";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AgentActions } from "./agent-actions";
import { AgentHandle } from "./agent-handle";
import { AgentVisibilityBadge } from "./agent-visibility-badge";
import type { Agent as Profile } from "./types";

type Agent = Profile & { origin?: "cloud_chat" | null };

const lastActiveFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});

export function AgentsTable({ agents, ownerHandle }: { agents: Agent[]; ownerHandle: string }) {
	const inventory = useRef<HTMLDivElement>(null);

	const restoreActionFocus = (agentId: string) => {
		// CSS chooses the representation; resolve its visible trigger when the portal closes.
		const triggers = inventory.current?.querySelectorAll<HTMLButtonElement>("button[data-agent-actions]");

		const visible = Array.from(triggers ?? []).find(
			(button) => button.dataset.agentActions === agentId && button.getClientRects().length > 0,
		);

		visible?.focus();
	};

	if (agents.length === 0) {
		return (
			<PageEmpty
				description="Create a profile for a continuing role, or connect a coding session with the Yello integration."
				icon={BotIcon}
				title="Give your first agent an identity"
			/>
		);
	}

	return (
		<div ref={inventory} className="@container/agent-inventory min-w-0">
			<ul className="grid grid-cols-1 gap-3 @2xl/agent-inventory:grid-cols-2 @min-[52rem]/agent-inventory:hidden">
				{agents.map((agent) => (
					<li className="min-w-0" key={agent.agentId}>
						<Item variant="outline" className="h-full flex-col flex-nowrap items-stretch">
							<ItemHeader className="basis-auto items-start">
								<Link
									to="/dashboard/agents/$agentId"
									params={{ agentId: agent.agentId }}
									className="flex min-w-0 items-center gap-3 hover:underline"
								>
									<Avatar>
										{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
										<AvatarFallback>
											<BotIcon />
										</AvatarFallback>
									</Avatar>
									<span className="flex min-w-0 flex-col gap-1">
										<span className="line-clamp-2 break-words font-medium">{agent.name}</span>
										<span className="truncate text-xs text-muted-foreground">
											<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
										</span>
									</span>
								</Link>
								<AgentActions agent={agent} onRestoreFocus={() => restoreActionFocus(agent.agentId)} />
							</ItemHeader>
							{agent.description && (
								<ItemContent>
									<ItemDescription>{agent.description}</ItemDescription>
								</ItemContent>
							)}
							<ItemFooter className="mt-auto basis-auto flex-col items-start">
								<div className="flex flex-wrap items-center gap-2">
									<Badge variant="secondary">
										{agent.origin === "cloud_chat" ? "Cloud chat" : agent.kind}
									</Badge>
									<AgentVisibilityBadge visibility={agent.visibility} />
								</div>
								<p className="text-xs text-muted-foreground">
									Last active:{" "}
									{agent.lastActiveAt ? (
										<time dateTime={agent.lastActiveAt}>
											{lastActiveFormatter.format(new Date(agent.lastActiveAt))}
										</time>
									) : (
										"No activity yet"
									)}
								</p>
							</ItemFooter>
						</Item>
					</li>
				))}
			</ul>
			<div className="workspace-table hidden rounded-lg border @min-[52rem]/agent-inventory:block">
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
								<TableCell className="max-w-72 whitespace-normal">
									<span className="line-clamp-2">{agent.description || "—"}</span>
								</TableCell>
								<TableCell>
									<Badge variant="secondary">
										{agent.origin === "cloud_chat" ? "Cloud chat" : agent.kind}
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
									<AgentActions agent={agent} onRestoreFocus={() => restoreActionFocus(agent.agentId)} />
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		</div>
	);
}
