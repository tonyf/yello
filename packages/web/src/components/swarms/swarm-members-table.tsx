import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SwarmMember } from "@/lib/api-types";

export function SwarmMembersTable({
	members,
	canManage,
	removing,
	onRemove,
}: {
	members: SwarmMember[];
	canManage: boolean;
	removing?: string | null;
	onRemove?: (member: SwarmMember) => void;
}) {
	return (
		<div className="rounded-lg border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Member</TableHead>
						<TableHead className="hidden md:table-cell">Description</TableHead>
						<TableHead className="hidden sm:table-cell">Status</TableHead>
						{canManage ? (
							<TableHead className="w-24">
								<span className="sr-only">Actions</span>
							</TableHead>
						) : null}
					</TableRow>
				</TableHeader>
				<TableBody>
					{members.length === 0 && (
						<TableRow>
							<TableCell colSpan={canManage ? 4 : 3} className="py-8 text-center text-muted-foreground">
								No members yet.
							</TableCell>
						</TableRow>
					)}
					{members.map((member) => (
						<TableRow key={member.agentProfileId}>
							<TableCell className="whitespace-normal">
								<span className="block font-medium break-words">{member.name}</span>
								<span className="block font-mono text-xs text-muted-foreground break-all">{member.handle}</span>
								<div className="mt-2 sm:hidden">
									<Badge className="capitalize" variant={member.status === "active" ? "default" : "secondary"}>
										{member.status}
									</Badge>
								</div>
								{member.description ? (
									<p className="mt-2 line-clamp-2 text-sm text-muted-foreground md:hidden">
										{member.description}
									</p>
								) : null}
							</TableCell>
							<TableCell className="hidden max-w-72 whitespace-normal text-muted-foreground md:table-cell">
								<span className="line-clamp-2">{member.description || "—"}</span>
							</TableCell>
							<TableCell className="hidden sm:table-cell">
								<Badge className="capitalize" variant={member.status === "active" ? "default" : "secondary"}>
									{member.status}
								</Badge>
							</TableCell>
							{canManage ? (
								<TableCell>
									{member.status === "active" ? (
										<Button
											aria-label={`Remove ${member.handle} from swarm`}
											className="min-h-11 sm:min-h-8"
											disabled={removing === member.agentProfileId}
											onClick={() => onRemove?.(member)}
											size="sm"
											variant="ghost"
										>
											Remove
										</Button>
									) : null}
								</TableCell>
							) : null}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
