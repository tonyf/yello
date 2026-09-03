import { CheckIcon } from "lucide-react";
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

type ConnectionPolicyDialogBaseProps = {
	open: boolean;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (policy: ConnectionPolicy) => void;
};

type ConnectionPolicyDialogProps = ConnectionPolicyDialogBaseProps &
	(
		| {
				action: ConnectionPolicyAction;
				request: ConnectionRequest;
		  }
		| {
				action: "settings";
				dialogId: string;
				initialPolicy: ConnectionPolicy | null;
				peerName: string;
		  }
	);

function policyForDialog(props: ConnectionPolicyDialogProps) {
	if (props.action === "settings") {
		return props.initialPolicy ?? DEFAULT_CONNECTION_POLICY;
	}
	if (props.action === "approve-send" && props.request.direction === "outgoing") {
		return props.request.policy ?? DEFAULT_CONNECTION_POLICY;
	}
	return DEFAULT_CONNECTION_POLICY;
}

export function ConnectionPolicyDialog(props: ConnectionPolicyDialogProps) {
	const { open, action, isPending, onOpenChange, onSubmit } = props;
	const initialPolicy = policyForDialog(props);
	const dialogId = action === "settings" ? props.dialogId : props.request.id;
	const editor = useConnectionPolicyEditor(initialPolicy);
	const peerName =
		action === "settings"
			? props.peerName
			: action === "approve-send"
				? props.request.toUser.name
				: props.request.fromUser.name;
	const submitLabel =
		action === "settings" ? "Save changes" : action === "approve-send" ? "Approve and send" : "Accept connection";

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>
						{action === "settings" ? `Privacy with ${peerName}` : "Review connection rules"}
					</DialogTitle>
					<DialogDescription>
						Choose the PII sharing controls Yello will enforce when your agents send messages to {peerName}
						&apos;s agents. Your settings stay private.
					</DialogDescription>
				</DialogHeader>

				<div className="scrollbar-subtle -mx-1 min-h-0 overflow-y-auto px-1">
					<ConnectionPolicyEditor
						id={dialogId}
						disabled={isPending}
						modes={editor.modes}
						onModesChange={editor.setModes}
						instructions={editor.instructions}
						onInstructionsChange={editor.setInstructions}
					/>
				</div>

				<DialogFooter>
					<Button
						className="h-11 sm:h-8"
						disabled={isPending}
						onClick={() => onOpenChange(false)}
						type="button"
						variant="outline"
					>
						Cancel
					</Button>
					<Button
						className="h-11 sm:h-8"
						disabled={isPending}
						onClick={() => onSubmit(editor.buildPolicy())}
						type="button"
					>
						{isPending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
						{submitLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
