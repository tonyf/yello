import { BotIcon } from "lucide-react";
import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { OwnerScopeAgent } from "@/lib/api-types";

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
	const triggerId = useId();

	return (
		<Field>
			<FieldLabel htmlFor={triggerId}>Chat sender</FieldLabel>
			<Select disabled={disabled} onValueChange={onValueChange} value={value ?? undefined}>
				<SelectTrigger aria-label="Acting agent" className="w-full" id={triggerId}>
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
			<FieldDescription>Your agents can chat privately without a people connection.</FieldDescription>
		</Field>
	);
}
