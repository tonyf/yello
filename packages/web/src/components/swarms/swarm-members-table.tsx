import { MoreHorizontalIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SwarmMember } from "@/lib/api-types";
import { usePresenceSnapshots } from "@/lib/presence";

export function SwarmMembersTable({
	members,
	canManage,
	removing,
	onRemove,
	creatorId,
	removableAgentIds = [],
}: {
	members: SwarmMember[];
	canManage: boolean;
	removing?: string | null;
	onRemove?: (member: SwarmMember) => void;
	creatorId?: string | null;
	removableAgentIds?: string[];
}) {
	const presence = usePresenceSnapshots(members.filter((m) => m.status === "active").map((m) => m.agentProfileId));

	// One lookup per render: large swarms receive frequent presence updates.
	const statuses = new Map(
		presence.data?.available && !presence.isError
			? presence.data.snapshots.map((snapshot) => [snapshot.agentId, snapshot.status])
			: [],
	);

	return (
		<ul className="flex flex-col divide-y">
			{members.map((member) => {
				const status = statuses.get(member.agentProfileId) ?? "unknown";

				return (
					<li key={member.agentProfileId} className="flex items-start gap-3 py-4">
						<div className="min-w-0 flex-1">
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-sm font-medium break-words">{member.name}</span>
								{creatorId === member.agentProfileId && <Badge variant="outline">Creator</Badge>}
							</div>
							<span className="block font-mono text-xs text-muted-foreground break-all">{member.handle}</span>
							<span className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
								{member.status === "active" ? (
									<>
										<span
											aria-hidden="true"
											className={
												status === "online"
													? "size-1.5 rounded-full bg-highlight"
													: "size-1.5 rounded-full bg-muted-foreground"
											}
										/>
										{presenceLabel(status)}
									</>
								) : member.status === "left" ? (
									"Left"
								) : (
									"Removed"
								)}
							</span>
						</div>
						{(canManage || removableAgentIds.includes(member.agentProfileId)) && member.status === "active" && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										size="icon"
										variant="ghost"
										className="size-11 shrink-0 sm:size-8"
										aria-label={`Actions for ${member.handle}`}
										disabled={removing === member.agentProfileId}
									>
										<MoreHorizontalIcon />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem variant="destructive" onSelect={() => onRemove?.(member)}>
										Remove {member.name}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</li>
				);
			})}
		</ul>
	);
}

function presenceLabel(status: string) {
	if (status === "online") return "Online";

	return status === "offline" ? "Offline" : "Presence unknown";
}
