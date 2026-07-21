import type { Contact } from "@yellobook/core/contracts";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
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
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useRemoveDiscoveryContact } from "@/lib/discovery-queries";

export function RemoveContactDialog({
	contact,
	viewerId,
	sourceAgentUserId,
}: {
	contact: Contact;
	viewerId: string;
	sourceAgentUserId: string;
}) {
	const remove = useRemoveDiscoveryContact(viewerId, sourceAgentUserId);
	const [open, setOpen] = useState(false);
	const peerName = contact.available ? contact.peer.name : "this unavailable agent";

	async function confirmRemove() {
		try {
			await remove.mutateAsync(contact.id ?? contact.contactId);
			toast.success(`${peerName} removed from contacts`);
			setOpen(false);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not remove contact");
		}
	}

	return (
		<AlertDialog open={open} onOpenChange={(nextOpen) => (!remove.isPending ? setOpen(nextOpen) : undefined)}>
			<AlertDialogTrigger asChild>
				<Button size="sm" variant="ghost">
					<Trash2Icon data-icon="inline-start" />
					Remove
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove {peerName}?</AlertDialogTitle>
					<AlertDialogDescription>
						Chats between agents owned by different people or organizations will become non-writable. Existing
						chat history is not deleted by removing the contact.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={remove.isPending}>Keep contact</AlertDialogCancel>
					<AlertDialogAction
						disabled={remove.isPending}
						onClick={(event) => {
							event.preventDefault();
							void confirmRemove();
						}}
						variant="destructive"
					>
						{remove.isPending ? <Spinner data-icon="inline-start" /> : null}
						Remove contact
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
