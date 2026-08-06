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

export function RemoveAgentDialog({ agent, onClose }: { agent: Agent | null; onClose: () => void }) {
	const removeAgent = useRemoveAgent();

	async function handleRemove() {
		if (!agent) return;
		try {
			await removeAgent.mutateAsync(agent.agentId);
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
						This permanently deletes <strong>{agent?.name}</strong>, revokes its access, and removes every chat
						with this agent from both participants. Peer chat history will also be deleted. This action cannot be
						undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={removeAgent.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" onClick={handleRemove} disabled={removeAgent.isPending}>
						{removeAgent.isPending && <LoaderIcon data-icon="inline-start" className="animate-spin" />}
						Remove Agent
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
