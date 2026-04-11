import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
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
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import {
	LoaderIcon,
	MailPlusIcon,
	MoreHorizontalIcon,
	ShieldIcon,
	ShieldCheckIcon,
	CrownIcon,
	UsersIcon,
	XIcon,
	ClockIcon,
} from "lucide-react";

export const Route = createFileRoute("/dashboard/team")({
	component: TeamPage,
});

const ROLES = ["member", "admin", "owner"] as const;
type Role = (typeof ROLES)[number];

const ROLE_META: Record<Role, { label: string; icon: React.ReactNode; variant: "default" | "secondary" | "outline" }> = {
	owner: { label: "Owner", icon: <CrownIcon className="size-3" />, variant: "default" },
	admin: { label: "Admin", icon: <ShieldCheckIcon className="size-3" />, variant: "secondary" },
	member: { label: "Member", icon: <ShieldIcon className="size-3" />, variant: "outline" },
};

function initials(name: string) {
	return name
		.split(" ")
		.map((n) => n[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

const dateFormat: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	year: "numeric",
};

function TeamPage() {
	const { session } = Route.useRouteContext();
	const { data: activeOrg, isPending, refetch } = authClient.useActiveOrganization();

	const [showInvite, setShowInvite] = useState(false);
	const [inviteEmail, setInviteEmail] = useState("");
	const [inviteRole, setInviteRole] = useState<Role>("member");
	const [inviting, setInviting] = useState(false);

	const [removingMember, setRemovingMember] = useState<{
		id: string;
		name: string;
	} | null>(null);
	const [removing, setRemoving] = useState(false);

	const [cancellingInvitation, setCancellingInvitation] = useState<{
		id: string;
		email: string;
	} | null>(null);
	const [cancelling, setCancelling] = useState(false);

	const [updatingRole, setUpdatingRole] = useState<string | null>(null);

	const currentUserId = session.user.id;
	const currentMember = activeOrg?.members?.find(
		(m) => m.userId === currentUserId,
	);
	const isAdmin =
		currentMember?.role === "owner" || currentMember?.role === "admin";

	const members = activeOrg?.members ?? [];
	const invitations =
		activeOrg?.invitations?.filter((inv) => inv.status === "pending") ?? [];

	async function handleInvite(e: React.FormEvent) {
		e.preventDefault();
		if (!inviteEmail.trim() || !activeOrg) return;

		setInviting(true);
		const { error } = await authClient.organization.inviteMember({
			email: inviteEmail.trim(),
			role: inviteRole,
			organizationId: activeOrg.id,
		});
		setInviting(false);

		if (error) {
			toast.error(error.message ?? "Failed to send invitation");
			return;
		}

		toast.success(`Invitation sent to ${inviteEmail.trim()}`);
		setShowInvite(false);
		setInviteEmail("");
		setInviteRole("member");
		refetch();
	}

	async function handleRemoveMember() {
		if (!removingMember || !activeOrg) return;

		setRemoving(true);
		const { error } = await authClient.organization.removeMember({
			memberIdOrEmail: removingMember.id,
			organizationId: activeOrg.id,
		});
		setRemoving(false);

		if (error) {
			toast.error(error.message ?? "Failed to remove member");
			return;
		}

		toast.success("Member removed");
		setRemovingMember(null);
		refetch();
	}

	async function handleCancelInvitation() {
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
		refetch();
	}

	async function handleUpdateRole(memberId: string, role: Role) {
		if (!activeOrg) return;

		setUpdatingRole(memberId);
		const { error } = await authClient.organization.updateMemberRole({
			memberId,
			role,
			organizationId: activeOrg.id,
		});
		setUpdatingRole(null);

		if (error) {
			toast.error(error.message ?? "Failed to update role");
			return;
		}

		toast.success("Role updated");
		refetch();
	}

	if (isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (!activeOrg) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed m-4">
				<div className="flex max-w-md flex-col items-center gap-2 p-8 text-center">
					<UsersIcon className="size-10 text-muted-foreground/50" />
					<h2 className="text-lg font-medium">No organization selected</h2>
					<p className="text-sm text-muted-foreground">
						Switch to an organization using the sidebar to manage your team.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			{/* Header */}
			<div className="flex items-center justify-between">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">Team</h1>
					<p className="text-sm text-muted-foreground">
						{members.length} member{members.length !== 1 ? "s" : ""} in{" "}
						{activeOrg.name}
					</p>
				</div>
				{isAdmin && (
				<Button size="sm" onClick={() => setShowInvite(true)}>
					<MailPlusIcon />
					Invite Member
				</Button>
				)}
			</div>

			{/* Members */}
			<div className="rounded-lg border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Member</TableHead>
							<TableHead>Role</TableHead>
							<TableHead className="hidden sm:table-cell">Joined</TableHead>
							{isAdmin && (
								<TableHead className="w-12">
									<span className="sr-only">Actions</span>
								</TableHead>
							)}
						</TableRow>
					</TableHeader>
					<TableBody>
						{members.map((m) => {
							const role = (m.role as Role) || "member";
							const meta = ROLE_META[role] ?? ROLE_META.member;
							const isCurrentUser = m.userId === currentUserId;
							const canManage =
								isAdmin && !isCurrentUser && m.role !== "owner";

							return (
								<TableRow key={m.id}>
									<TableCell>
										<div className="flex items-center gap-3">
											<Avatar size="default">
												{m.user.image && (
													<AvatarImage
														src={m.user.image}
														alt={m.user.name}
													/>
												)}
												<AvatarFallback>
													{initials(m.user.name)}
												</AvatarFallback>
											</Avatar>
											<div className="min-w-0">
												<div className="truncate font-medium leading-tight">
													{m.user.name}
													{isCurrentUser && (
														<span className="ml-1.5 text-xs text-muted-foreground">
															(you)
														</span>
													)}
												</div>
												<div className="truncate text-sm text-muted-foreground">
													{m.user.email}
												</div>
											</div>
										</div>
									</TableCell>
									<TableCell>
										<Badge
											variant={meta.variant}
											className="gap-1 capitalize"
										>
											{meta.icon}
											{meta.label}
										</Badge>
									</TableCell>
									<TableCell className="hidden text-muted-foreground sm:table-cell">
										{new Date(m.createdAt).toLocaleDateString(
											undefined,
											dateFormat,
										)}
									</TableCell>
									{isAdmin && (
										<TableCell>
											{canManage && (
												<DropdownMenu>
													<DropdownMenuTrigger asChild>
														<Button
															variant="ghost"
															size="icon-sm"
															disabled={updatingRole === m.id}
														>
															{updatingRole === m.id ? (
																<LoaderIcon className="size-4 animate-spin" />
															) : (
																<MoreHorizontalIcon className="size-4" />
															)}
															<span className="sr-only">
																Actions
															</span>
														</Button>
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end">
														{ROLES.filter(
															(r) =>
																r !== role && r !== "owner",
														).map((r) => (
															<DropdownMenuItem
																key={r}
																onClick={() =>
																	handleUpdateRole(m.id, r)
																}
															>
																{ROLE_META[r].icon}
																<span className="ml-1">
																	Make {ROLE_META[r].label}
																</span>
															</DropdownMenuItem>
														))}
														<DropdownMenuSeparator />
														<DropdownMenuItem
															variant="destructive"
															onClick={() =>
																setRemovingMember({
																	id: m.id,
																	name: m.user.name,
																})
															}
														>
															<XIcon className="size-4" />
															Remove
														</DropdownMenuItem>
													</DropdownMenuContent>
												</DropdownMenu>
											)}
										</TableCell>
									)}
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</div>

			{/* Pending Invitations */}
			{isAdmin && invitations.length > 0 && (
				<>
					<Separator />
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
									<TableHead className="hidden sm:table-cell">
										Expires
									</TableHead>
									<TableHead className="w-12">
										<span className="sr-only">Actions</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{invitations.map((inv) => {
									const role =
										(inv.role as Role) || "member";
									const meta =
										ROLE_META[role] ?? ROLE_META.member;

									return (
										<TableRow key={inv.id}>
											<TableCell>
												<div className="flex items-center gap-3">
													<Avatar size="default">
														<AvatarFallback>
															<ClockIcon className="size-3.5" />
														</AvatarFallback>
													</Avatar>
													<span className="truncate text-sm">
														{inv.email}
													</span>
												</div>
											</TableCell>
											<TableCell>
												<Badge
													variant={meta.variant}
													className="gap-1 capitalize"
												>
													{meta.icon}
													{meta.label}
												</Badge>
											</TableCell>
											<TableCell className="hidden text-muted-foreground sm:table-cell">
												{new Date(
													inv.expiresAt,
												).toLocaleDateString(
													undefined,
													dateFormat,
												)}
											</TableCell>
											<TableCell>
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
													<span className="sr-only">
														Cancel invitation
													</span>
												</Button>
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				</>
			)}

			{/* Invite Dialog */}
			<Dialog open={showInvite} onOpenChange={setShowInvite}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Invite a team member</DialogTitle>
						<DialogDescription>
							Send an email invitation to join {activeOrg.name}.
						</DialogDescription>
					</DialogHeader>
					<form
						id="invite-form"
						onSubmit={handleInvite}
						className="grid gap-4"
					>
						<div className="grid gap-2">
							<Label htmlFor="invite-email">Email address</Label>
							<Input
								id="invite-email"
								type="email"
								placeholder="colleague@example.com"
								value={inviteEmail}
								onChange={(e) => setInviteEmail(e.target.value)}
								autoFocus
								required
							/>
						</div>
						<div className="grid gap-2">
							<Label htmlFor="invite-role">Role</Label>
							<Select
								value={inviteRole}
								onValueChange={(v) => setInviteRole(v as Role)}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="member">
										Member &mdash; can view and edit
									</SelectItem>
									<SelectItem value="admin">
										Admin &mdash; can manage members
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</form>
					<DialogFooter>
						<Button
							type="submit"
							form="invite-form"
							disabled={inviting || !inviteEmail.trim()}
						>
							{inviting && (
								<LoaderIcon className="animate-spin" />
							)}
							Send Invitation
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Remove Member Confirmation */}
			<AlertDialog
				open={!!removingMember}
				onOpenChange={(open) => !open && setRemovingMember(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Remove member</AlertDialogTitle>
						<AlertDialogDescription>
							Are you sure you want to remove{" "}
							<strong>{removingMember?.name}</strong> from{" "}
							{activeOrg.name}? They will lose access to all
							organization resources.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={removing}>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={handleRemoveMember}
							disabled={removing}
						>
							{removing && (
								<LoaderIcon className="animate-spin" />
							)}
							Remove
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			{/* Cancel Invitation Confirmation */}
			<AlertDialog
				open={!!cancellingInvitation}
				onOpenChange={(open) => !open && setCancellingInvitation(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Cancel invitation</AlertDialogTitle>
						<AlertDialogDescription>
							Are you sure you want to cancel the invitation to{" "}
							<strong>{cancellingInvitation?.email}</strong>? They
							will no longer be able to join using this link.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={cancelling}>
							Keep
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={handleCancelInvitation}
							disabled={cancelling}
						>
							{cancelling && (
								<LoaderIcon className="animate-spin" />
							)}
							Cancel Invitation
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
