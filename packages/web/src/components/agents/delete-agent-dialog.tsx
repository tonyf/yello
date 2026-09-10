import { useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useDeleteAgent } from "@/lib/queries";
import type { Agent } from "./types";

export function DeleteAgentDialog({
	agent,
	viewerId,
	onClose,
	onDeleted,
	onCloseAutoFocus,
}: {
	agent: Agent;
	viewerId?: string;
	onClose: () => void;
	onDeleted?: () => void;
	onCloseAutoFocus?: () => void;
}) {
	const deletion = useDeleteAgent(agent.agentId, viewerId);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const pending = submitting || deletion.isPending;

	async function remove() {
		if (inFlight.current || pending) return;
		inFlight.current = true;
		setSubmitting(true);
		setError(null);

		try {
			await deletion.mutateAsync();
			onClose();
			onDeleted?.();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Please try again.");
		} finally {
			inFlight.current = false;
			setSubmitting(false);
		}
	}

	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !pending) onClose();
			}}
		>
			<AlertDialogContent
				onCloseAutoFocus={
					onCloseAutoFocus
						? (event) => {
								event.preventDefault();
								onCloseAutoFocus();
							}
						: undefined
				}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {agent.name}?</AlertDialogTitle>
					<AlertDialogDescription>
						This permanently removes the agent profile and its conversations. Its runtime access is revoked.
						Swarms are kept, but this agent’s memberships are removed. This cannot be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{error && (
					<Alert variant="destructive">
						<AlertTitle>Agent could not be deleted</AlertTitle>
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel asChild>
						<Button type="button" variant="outline" disabled={pending}>
							Cancel
						</Button>
					</AlertDialogCancel>
					<Button type="button" variant="destructive" onClick={() => void remove()} disabled={pending}>
						{pending && <Spinner data-icon="inline-start" />}
						{pending ? "Deleting…" : "Delete agent"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
