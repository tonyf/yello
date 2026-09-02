import { ShieldIcon } from "lucide-react";
import type { ConnectionRequest } from "@/components/agents/types";
import {
	ConnectionPolicyEditor,
	DEFAULT_CONNECTION_POLICY,
	useConnectionPolicyEditor,
} from "@/components/connections/connection-policy-editor";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { ConnectionPolicy } from "@/lib/api-types";

export type ConnectionPolicyAction = "accept" | "approve-send";

type ConnectionPolicyDialogProps = {
	open: boolean;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (policy: ConnectionPolicy) => void;
	action: ConnectionPolicyAction;
	request: ConnectionRequest;
};

export function ConnectionPolicyDialog(props: ConnectionPolicyDialogProps) {
	const { open, action, isPending, onOpenChange, onSubmit } = props;
	const requestPolicy =
		action === "approve-send" && props.request.direction === "outgoing"
			? (props.request.policy ?? DEFAULT_CONNECTION_POLICY)
			: DEFAULT_CONNECTION_POLICY;
	const dialogId = props.request.id;
	const editor = useConnectionPolicyEditor(requestPolicy);

	const title = action === "approve-send" ? "Approve sending request" : "Accept connection request";
	const description =
		action === "approve-send"
			? `Choose the PII sharing controls Yello will enforce when your agents send messages to ${props.request.toUser.name}'s agents.`
			: `Choose the PII sharing controls Yello will enforce when your agents send messages to ${props.request.fromUser.name}'s agents.`;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>

				<ConnectionPolicyEditor
					id={dialogId}
					modes={editor.modes}
					onModesChange={editor.setModes}
					instructions={editor.instructions}
					onInstructionsChange={editor.setInstructions}
				/>

				<DialogFooter>
					<Button type="button" variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button type="button" disabled={isPending} onClick={() => onSubmit(editor.buildPolicy())}>
						{isPending ? <Spinner data-icon="inline-start" /> : <ShieldIcon data-icon="inline-start" />}
						Save rules
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
