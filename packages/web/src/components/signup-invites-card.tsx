import { BanIcon, LoaderIcon, MailIcon } from "lucide-react";
import { toast } from "sonner";
import type { SignupInvite } from "@/components/agents/types";
import { DATE_FORMAT } from "@/components/agents/types";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRevokeSignupInvite, useSignupInvites } from "@/lib/queries";

type DisplayStatus = SignupInvite["status"];

function displayStatus(invite: SignupInvite): DisplayStatus {
	if (invite.status === "pending" && new Date(invite.expiresAt).getTime() < Date.now()) {
		return "expired";
	}
	return invite.status;
}

const STATUS_BADGE_VARIANT: Record<DisplayStatus, "default" | "secondary" | "destructive" | "outline"> = {
	pending: "secondary",
	accepted: "default",
	revoked: "destructive",
	expired: "outline",
};

function expiryLabel(invite: SignupInvite, status: DisplayStatus) {
	if (status !== "pending") return "—";
	const days = Math.max(0, Math.ceil((new Date(invite.expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
	const date = new Date(invite.expiresAt).toLocaleDateString(undefined, DATE_FORMAT);
	return `${date} (${days} day${days !== 1 ? "s" : ""} left)`;
}

function RevokeInviteAction({ invite }: { invite: SignupInvite }) {
	const revokeInvite = useRevokeSignupInvite();

	return (
		<AlertDialog>
			<AlertDialogTrigger asChild>
				<Button variant="ghost" size="sm" disabled={revokeInvite.isPending}>
					<BanIcon className="size-3.5" />
					Revoke
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Revoke invite?</AlertDialogTitle>
					<AlertDialogDescription>
						The signup link sent to {invite.email} will stop working immediately.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						onClick={async () => {
							try {
								await revokeInvite.mutateAsync(invite.id);
								toast.success("Invite revoked");
							} catch (err) {
								toast.error(err instanceof Error ? err.message : "Failed to revoke invite");
							}
						}}
					>
						Revoke
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

export function SignupInvitesCard() {
	const { data: invites, isPending, error } = useSignupInvites();

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2 text-base">
					<MailIcon className="size-4" />
					Sent invites
				</CardTitle>
				<CardDescription>Signup invites you have sent and their current status.</CardDescription>
			</CardHeader>
			<CardContent>
				{isPending ? (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						Loading invites…
					</div>
				) : error ? (
					<p className="text-sm text-destructive">{error.message}</p>
				) : !invites || invites.length === 0 ? (
					<p className="text-sm text-muted-foreground">No invites sent yet.</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Email</TableHead>
								<TableHead>Status</TableHead>
								<TableHead>Expires</TableHead>
								<TableHead className="w-px" />
							</TableRow>
						</TableHeader>
						<TableBody>
							{invites.map((invite) => {
								const status = displayStatus(invite);
								return (
									<TableRow key={invite.id}>
										<TableCell className="font-medium">{invite.email}</TableCell>
										<TableCell>
											<Badge variant={STATUS_BADGE_VARIANT[status]}>{status}</Badge>
										</TableCell>
										<TableCell className="text-muted-foreground">{expiryLabel(invite, status)}</TableCell>
										<TableCell className="text-right">
											{status === "pending" && <RevokeInviteAction invite={invite} />}
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}
