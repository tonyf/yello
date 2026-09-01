import type { OwnerScopeAgent } from "@/lib/api-types";
import { BotIcon } from "lucide-react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function ActingAgentSelect({
	agents,
	value,
	onValueChange,
	disabled,
}: {
	agents: ReadonlyArray<OwnerScopeAgent>;
	value: string | null;
	onValueChange: (agentId: string) => void;
	disabled?: boolean;
}) {
	return (
		<Field>
			<FieldLabel htmlFor="acting-agent">Chat sender</FieldLabel>
			<Select disabled={disabled} onValueChange={onValueChange} value={value ?? undefined}>
				<SelectTrigger aria-label="Acting agent" className="w-full sm:w-80" id="acting-agent">
					<BotIcon />
					<SelectValue placeholder="Choose one of your agents" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{agents.map((agent) => (
							<SelectItem key={agent.agentId} value={agent.agentId}>
								<span className="truncate">{agent.name}</span>
								<span className="truncate text-muted-foreground">@{agent.username}</span>
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			<FieldDescription>
				Any live agent can chat with your other agents. Cross-owner chats require a public sender.
			</FieldDescription>
		</Field>
	);
}
