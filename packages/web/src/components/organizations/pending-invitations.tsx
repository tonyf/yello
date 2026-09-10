import { ClockIcon, CrownIcon, LoaderIcon, SendIcon, ShieldCheckIcon, ShieldIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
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
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { authClient } from "@/lib/auth-client";

export const ROLES = ["member", "admin", "owner"] as const;

export type Role = (typeof ROLES)[number];

export function organizationRoles(roles: string | undefined): Role[] {
	if (!roles) return [];
	const supportedRoles = new Set<string>(ROLES);

	return roles
		.split(",")
		.map((role) => role.trim())
		.filter((role): role is Role => supportedRoles.has(role));
}

export function hasOrganizationRole(roles: string | undefined, role: Role) {
	return organizationRoles(roles).includes(role);
}

export const ROLE_META: Record<
	Role,
	{ label: string; icon: React.ReactNode; variant: "default" | "secondary" | "outline" }
> = {
	owner: { label: "Owner", icon: <CrownIcon className="size-3" />, variant: "default" },
	admin: { label: "Admin", icon: <ShieldCheckIcon className="size-3" />, variant: "secondary" },
	member: { label: "Member", icon: <ShieldIcon className="size-3" />, variant: "outline" },
};

const dateFormat: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

export type PendingInvitation = {
	id: string;
	email: string;
	role: string;
	expiresAt: Date | string;
};

/**
 * Pending collaborator invitations table with resend + cancel actions.
 *
 * Resend uses Better Auth's native `inviteMember({ ..., resend: true })`, which
 * re-sends the invitation email for an already-invited address (no cancel +
 * re-create needed).
 */
export function PendingInvitations({
	organizationId,
	invitations,
	canManage,
	isOwner,
	onChanged,
}: {
	organizationId: string;
	invitations: PendingInvitation[];
	canManage: boolean;
	isOwner: boolean;
	onChanged?: () => void;
}) {
	const [resendingId, setResendingId] = useState<string | null>(null);
	const [cancellingInvitation, setCancellingInvitation] = useState<{ id: string; email: string } | null>(null);
	const [cancelling, setCancelling] = useState(false);

	async function handleResend(inv: PendingInvitation) {
		setResendingId(inv.id);

		const { error } = await authClient.organization.inviteMember({
			email: inv.email,
			role: z.enum(["owner", "admin", "member"]).parse(inv.role),
			organizationId,
			resend: true,
		});

		setResendingId(null);

		if (error) {
			toast.error(error.message ?? "Failed to resend invitation");

			return;
		}

		toast.success(`Invitation resent to ${inv.email}`);
		onChanged?.();
	}

	async function handleCancel() {
		if (!cancellingInvitation) return;

		setCancelling(true);

		const { error } = await authClient.organization.cancelInvitation({
			invitationId: cancellingInvitation.id,
		});

		setCancelling(false);

		if (error) {
			toast.error(error.message ?? "Failed to cancel invitation");

			return;
		}

		toast.success("Invitation cancelled");
		setCancellingInvitation(null);
		onChanged?.();
	}

	return (
		<>
			<div>
				<h2 className="text-lg font-medium">Pending Invitations</h2>
				<p className="text-sm text-muted-foreground">
					{invitations.length} pending invitation
					{invitations.length !== 1 ? "s" : ""}
				</p>
			</div>
			<div className="rounded-lg border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Email</TableHead>
							<TableHead>Role</TableHead>
							<TableHead className="hidden sm:table-cell">Expires</TableHead>
							<TableHead className="w-20">
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{invitations.map((inv) => {
							const roles = organizationRoles(inv.role);
							const displayedRoles = roles.length > 0 ? roles : (["member"] as const);
							const canAct = canManage && (isOwner || !roles.includes("owner"));

							return (
								<TableRow key={inv.id}>
									<TableCell>
										<div className="flex items-center gap-3">
											<Avatar size="default">
												<AvatarFallback>
													<ClockIcon className="size-3.5" />
												</AvatarFallback>
											</Avatar>
											<span className="truncate text-sm">{inv.email}</span>
										</div>
									</TableCell>
									<TableCell>
										<div className="flex flex-wrap gap-1">
											{displayedRoles.map((role) => {
												const meta = ROLE_META[role];

												return (
													<Badge key={role} variant={meta.variant} className="gap-1 capitalize">
														{meta.icon}
														{meta.label}
													</Badge>
												);
											})}
										</div>
									</TableCell>
									<TableCell className="hidden text-muted-foreground sm:table-cell">
										Expires {new Date(inv.expiresAt).toLocaleDateString(undefined, dateFormat)}
									</TableCell>
									<TableCell>
										{canAct && (
											<div className="flex items-center justify-end gap-1">
												<Button
													variant="ghost"
													size="icon-sm"
													disabled={resendingId === inv.id}
													onClick={() => handleResend(inv)}
												>
													{resendingId === inv.id ? (
														<LoaderIcon className="size-4 animate-spin" />
													) : (
														<SendIcon className="size-4" />
													)}
													<span className="sr-only">Resend invitation</span>
												</Button>
												<Button
													variant="ghost"
													size="icon-sm"
													onClick={() =>
														setCancellingInvitation({
															id: inv.id,
															email: inv.email,
														})
													}
												>
													<XIcon className="size-4" />
													<span className="sr-only">Cancel invitation</span>
												</Button>
											</div>
										)}
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</div>

			{/* Cancel Invitation Confirmation */}
			<AlertDialog open={!!cancellingInvitation} onOpenChange={(open) => !open && setCancellingInvitation(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Cancel invitation</AlertDialogTitle>
						<AlertDialogDescription>
							Are you sure you want to cancel the invitation to <strong>{cancellingInvitation?.email}</strong>?
							They will no longer be able to join using this link.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={cancelling}>Keep</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={handleCancel} disabled={cancelling}>
							{cancelling && <LoaderIcon className="animate-spin" />}
							Cancel Invitation
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
