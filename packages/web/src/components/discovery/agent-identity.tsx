import type { AgentIdentity } from "@yellobook/core/contracts";
import { BotIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

function initials(name: string) {
	return name
		.split(/\s+/)
		.map((part) => part[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();
}

export function AgentIdentityView({ agent }: { agent: AgentIdentity }) {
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
