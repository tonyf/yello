import { LoaderIcon } from "lucide-react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useRemoveAgent } from "@/lib/queries";
import type { Agent } from "./types";

export function RemoveAgentDialog({
	agent,
	orgId,
	orgName,
	onClose,
}: {
	agent: Agent | null;
	orgId: string;
	orgName: string;
	onClose: () => void;
}) {
	const removeAgent = useRemoveAgent(orgId);

	async function handleRemove() {
		if (!agent) return;
		try {
			await removeAgent.mutateAsync(agent.memberId);
			toast.success(`${agent.name} has been removed`);
			onClose();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to remove agent");
		}
	}

	return (
		<AlertDialog open={!!agent} onOpenChange={(open) => !open && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove agent</AlertDialogTitle>
					<AlertDialogDescription>
						Are you sure you want to remove <strong>{agent?.name}</strong> from {orgName}? The agent will
						lose all access and capability grants will be revoked.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={removeAgent.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" onClick={handleRemove} disabled={removeAgent.isPending}>
						{removeAgent.isPending && <LoaderIcon className="animate-spin" />}
						Remove Agent
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
