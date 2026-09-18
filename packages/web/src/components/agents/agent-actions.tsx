import { MoreHorizontalIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { authClient } from "@/lib/auth-client";
import { DeleteAgentDialog } from "./delete-agent-dialog";
import { EditAgentDialog, type EditableAgent } from "./edit-agent-dialog";

export function AgentActions({
	agent,
	onDeleted,
	onRestoreFocus,
}: {
	agent: EditableAgent;
	onDeleted?: () => void;
	onRestoreFocus?: () => void;
}) {
	const { data: session } = authClient.useSession();
	const [action, setAction] = useState<"edit" | "delete" | null>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const restoreFocus = onRestoreFocus ?? (() => trigger.current?.focus());

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						ref={trigger}
						data-agent-actions={agent.agentId}
						variant="ghost"
						size="icon-sm"
						aria-label={`Actions for ${agent.name}`}
					>
						<MoreHorizontalIcon />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="end"
					onCloseAutoFocus={(event) => {
						if (action) event.preventDefault();
						else if (onRestoreFocus) {
							event.preventDefault();
							restoreFocus();
						}
					}}
				>
					<DropdownMenuGroup>
						<DropdownMenuItem onSelect={() => setAction("edit")}>
							<PencilIcon />
							Edit agent
						</DropdownMenuItem>
						<DropdownMenuItem variant="destructive" onSelect={() => setAction("delete")}>
							<Trash2Icon />
							Delete agent
						</DropdownMenuItem>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{action === "edit" && (
				<EditAgentDialog
					agent={agent}
					viewerId={session?.user.id}
					onClose={() => setAction(null)}
					onCloseAutoFocus={restoreFocus}
				/>
			)}
			{action === "delete" && (
				<DeleteAgentDialog
					agent={agent}
					viewerId={session?.user.id}
					onClose={() => setAction(null)}
					onDeleted={onDeleted}
					onCloseAutoFocus={restoreFocus}
				/>
			)}
		</>
	);
}
