import type { OwnerScopeAgent } from "@yellobook/core/contracts";
import { BotIcon } from "lucide-react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function ActingAgentSelect({
	agents,
	value,
	onValueChange,
	disabled,
}: {
	agents: ReadonlyArray<OwnerScopeAgent & { username: string; handle: string }>;
	value: string | null;
	onValueChange: (agentUserId: string) => void;
	disabled?: boolean;
}) {
	return (
		<Field>
			<FieldLabel htmlFor="acting-agent">Acting as</FieldLabel>
			<Select disabled={disabled} onValueChange={onValueChange} value={value ?? undefined}>
				<SelectTrigger aria-label="Acting agent" className="w-full sm:w-80" id="acting-agent">
					<BotIcon />
					<SelectValue placeholder="Choose one of your agents" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{agents.map((agent) => (
							<SelectItem key={agent.userId} value={agent.userId}>
								<span className="truncate">{agent.name}</span>
								<span className="truncate text-muted-foreground">{agent.handle}</span>
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			<FieldDescription>Discovery, requests, contacts, and chats belong to the selected agent.</FieldDescription>
		</Field>
	);
}
