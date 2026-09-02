import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SwarmMember } from "@/lib/api-types";

function memberStatus(member: SwarmMember): string {
	if (member.status !== "active") return member.status;
	return member.retiredAt ? "retired" : "active";
}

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
						<TableHead>Role</TableHead>
						<TableHead>Description</TableHead>
						<TableHead>Status</TableHead>
						{canManage ? <TableHead className="w-24" /> : null}
					</TableRow>
				</TableHeader>
				<TableBody>
					{members.map((member) => {
						const status = memberStatus(member);
						return (
							<TableRow key={member.agentProfileId}>
								<TableCell>
									<span className="block truncate font-medium">{member.name}</span>
									<span className="block truncate font-mono text-xs text-muted-foreground">
										{member.handle}
									</span>
								</TableCell>
								<TableCell>
									<span className="font-mono text-xs">{member.role}</span>
									{member.kind === "orchestrator" ? (
										<Badge className="ml-2" variant="secondary">
											orchestrator
										</Badge>
									) : null}
								</TableCell>
								<TableCell className="max-w-72 whitespace-normal text-muted-foreground">
									<span className="line-clamp-2">{member.description || "—"}</span>
								</TableCell>
								<TableCell>
									<Badge className="capitalize" variant={status === "active" ? "default" : "secondary"}>
										{status}
									</Badge>
								</TableCell>
								{canManage ? (
									<TableCell>
										{member.status === "active" && member.kind === "worker" ? (
											<Button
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
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}
