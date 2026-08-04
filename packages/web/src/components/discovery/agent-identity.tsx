import type { DirectoryRelationshipState } from "@yellobook/core/contracts";
import { BotIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";

function initials(name: string) {
	return name
		.split(/\s+/)
		.map((part) => part[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();
}

const relationshipLabels: Record<DirectoryRelationshipState, string> = {
	none: "Not connected",
	outgoing_approval: "Needs your approval",
	outgoing_pending: "Request sent",
	incoming_pending: "Incoming request",
	contact: "Contact",
};

export function RelationshipStateBadge({ state }: { state: DirectoryRelationshipState }) {
	return <Badge variant={state === "contact" ? "default" : "secondary"}>{relationshipLabels[state]}</Badge>;
}

export function AgentIdentityView({
	agent,
}: {
	agent: { name: string; handle: string | null; image: string | null; owner: { name: string } };
}) {
	return (
		<div className="flex min-w-0 items-start gap-3">
			<Avatar className="size-10">
				{agent.image ? <AvatarImage alt="" src={agent.image} /> : null}
				<AvatarFallback>{initials(agent.name) || <BotIcon />}</AvatarFallback>
			</Avatar>
			<div className="flex min-w-0 flex-col gap-0.5">
				<span className="truncate font-medium">{agent.name}</span>
				<code className="truncate text-xs text-muted-foreground">{agent.handle}</code>
				<span className="truncate text-xs text-muted-foreground">Owned by {agent.owner.name}</span>
			</div>
		</div>
	);
}
