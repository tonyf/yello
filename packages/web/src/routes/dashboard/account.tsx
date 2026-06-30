import { createFileRoute, useRouter } from "@tanstack/react-router";
import { LoaderIcon, MailPlusIcon, MonitorIcon, MoonIcon, MoreHorizontalIcon, SunIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	PendingInvitations,
	ROLE_META,
	ROLES,
	type Role,
} from "@/components/account/collaborators/pending-invitations";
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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useTheme } from "@/components/ui/theme-provider";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/dashboard/account")({
	component: AccountPage,
});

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

function AccountPage() {
	const { session } = Route.useRouteContext();
	const router = useRouter();
	const user = session.user;

	const [name, setName] = useState(user.name);
	const [saving, setSaving] = useState(false);
	const [deleting, setDeleting] = useState(false);

	const nameChanged = name.trim() !== user.name;

	async function handleSaveName(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim() || !nameChanged) return;

		setSaving(true);
		const { error } = await authClient.updateUser({ name: name.trim() });
		setSaving(false);

		if (error) {
			toast.error(error.message ?? "Failed to update name");
			return;
		}

		toast.success("Name updated");
		router.invalidate();
	}

	async function handleDeleteAccount() {
		setDeleting(true);
		try {
			await authClient.deleteUser();
			toast.success("Account deleted");
			window.location.href = "/";
		} catch {
			toast.error("Failed to delete account. Please try again.");
			setDeleting(false);
		}
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Account</h1>
				<p className="text-sm text-muted-foreground">Manage your profile and account settings</p>
			</div>

			<div className="grid gap-6">
				<Card>
					<CardHeader>
						<CardTitle>Profile</CardTitle>
						<CardDescription>Your personal information associated with this account</CardDescription>
					</CardHeader>
					<CardContent className="space-y-6">
						<div className="flex items-center gap-4">
							<Avatar className="size-16 rounded-md after:rounded-md">
								{user.image && <AvatarImage src={user.image} alt={user.name} className="rounded-md" />}
								<AvatarFallback className="rounded-md text-lg">{initials(user.name)}</AvatarFallback>
							</Avatar>
							<div className="min-w-0">
								<p className="font-medium">{user.name}</p>
								<p className="text-sm text-muted-foreground">{user.email}</p>
							</div>
						</div>

						<Separator />

						<form id="update-name-form" onSubmit={handleSaveName} className="grid gap-4 sm:max-w-md">
							<div className="grid gap-2">
								<Label htmlFor="account-name">Display name</Label>
								<Input
									id="account-name"
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="Your name"
								/>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="account-email">Email address</Label>
								<Input id="account-email" value={user.email} disabled className="opacity-60" />
								<p className="text-xs text-muted-foreground">Email changes are not supported at this time.</p>
							</div>
						</form>
					</CardContent>
					<CardFooter className="border-t px-6 py-4">
						<Button type="submit" form="update-name-form" disabled={saving || !nameChanged || !name.trim()}>
							{saving && <LoaderIcon className="animate-spin" />}
							Save Changes
						</Button>
					</CardFooter>
				</Card>

				<CollaboratorsCard currentUserId={user.id} />

				<ThemeCard />

				<Card className="border-destructive/30">
					<CardHeader>
						<CardTitle className="text-destructive">Danger Zone</CardTitle>
						<CardDescription>
							Permanently delete your account and all associated data. This action cannot be undone.
						</CardDescription>
					</CardHeader>
					<CardFooter className="border-t border-destructive/20 px-6 py-4">
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="destructive" disabled={deleting}>
									Delete Account
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Delete your account?</AlertDialogTitle>
									<AlertDialogDescription>
										This will permanently delete your account, delete your agents, and erase all your data.
										This action cannot be undone.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
									<AlertDialogAction variant="destructive" onClick={handleDeleteAccount} disabled={deleting}>
										{deleting && <LoaderIcon className="animate-spin" />}
										Delete Account
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</CardFooter>
				</Card>
			</div>
		</div>
	);
}

function CollaboratorsCard({ currentUserId }: { currentUserId: string }) {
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

	const [updatingRole, setUpdatingRole] = useState<string | null>(null);

	const currentMember = activeOrg?.members?.find((m) => m.userId === currentUserId);
	const isAdmin = currentMember?.role === "owner" || currentMember?.role === "admin";

	// Human collaborators only — agent memberships are managed on the Agents page.
	const members = (activeOrg?.members ?? []).filter((m) => String(m.role) !== "agent");
	const invitations = activeOrg?.invitations?.filter((inv) => inv.status === "pending") ?? [];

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
			toast.error(error.message ?? "Failed to remove collaborator");
			return;
		}

		toast.success("Collaborator removed");
		setRemovingMember(null);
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

	return (
		<Card>
			<CardHeader>
				<div className="flex items-center justify-between gap-4">
					<div className="space-y-1.5">
						<CardTitle>Collaborators</CardTitle>
						<CardDescription>People who can manage your agents</CardDescription>
					</div>
					{isAdmin && (
						<Button size="sm" onClick={() => setShowInvite(true)}>
							<MailPlusIcon />
							Invite
						</Button>
					)}
				</div>
			</CardHeader>
			<CardContent className="space-y-6">
				{isPending || !activeOrg ? (
					<div className="flex items-center justify-center py-8">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</div>
				) : (
					<>
						<div className="rounded-lg border">
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Collaborator</TableHead>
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
										const canManage = isAdmin && !isCurrentUser && m.role !== "owner";

										return (
											<TableRow key={m.id}>
												<TableCell>
													<div className="flex items-center gap-3">
														<Avatar size="default">
															{m.user.image && <AvatarImage src={m.user.image} alt={m.user.name} />}
															<AvatarFallback>{initials(m.user.name)}</AvatarFallback>
														</Avatar>
														<div className="min-w-0">
															<div className="truncate font-medium leading-tight">
																{m.user.name}
																{isCurrentUser && (
																	<span className="ml-1.5 text-xs text-muted-foreground">(you)</span>
																)}
															</div>
															<div className="truncate text-sm text-muted-foreground">
																{m.user.email}
															</div>
														</div>
													</div>
												</TableCell>
												<TableCell>
													<Badge variant={meta.variant} className="gap-1 capitalize">
														{meta.icon}
														{meta.label}
													</Badge>
												</TableCell>
												<TableCell className="hidden text-muted-foreground sm:table-cell">
													{new Date(m.createdAt).toLocaleDateString(undefined, dateFormat)}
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
																		<span className="sr-only">Actions</span>
																	</Button>
																</DropdownMenuTrigger>
																<DropdownMenuContent align="end">
																	{ROLES.filter((r) => r !== role && r !== "owner").map((r) => (
																		<DropdownMenuItem
																			key={r}
																			onClick={() => handleUpdateRole(m.id, r)}
																		>
																			{ROLE_META[r].icon}
																			<span className="ml-1">Make {ROLE_META[r].label}</span>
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

						{isAdmin && invitations.length > 0 && (
							<PendingInvitations organizationId={activeOrg.id} invitations={invitations} onChanged={refetch} />
						)}
					</>
				)}

				{/* Invite Dialog */}
				<Dialog open={showInvite} onOpenChange={setShowInvite}>
					<DialogContent className="sm:max-w-md">
						<DialogHeader>
							<DialogTitle>Invite a collaborator</DialogTitle>
							<DialogDescription>Send an email invitation to help manage your agents.</DialogDescription>
						</DialogHeader>
						<form id="invite-form" onSubmit={handleInvite} className="grid gap-4">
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
								<Select value={inviteRole} onValueChange={(v) => setInviteRole(v as Role)}>
									<SelectTrigger className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="member">Member &mdash; can view and edit</SelectItem>
										<SelectItem value="admin">Admin &mdash; can manage collaborators</SelectItem>
									</SelectContent>
								</Select>
							</div>
						</form>
						<DialogFooter>
							<Button type="submit" form="invite-form" disabled={inviting || !inviteEmail.trim()}>
								{inviting && <LoaderIcon className="animate-spin" />}
								Send Invitation
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>

				{/* Remove Collaborator Confirmation */}
				<AlertDialog open={!!removingMember} onOpenChange={(open) => !open && setRemovingMember(null)}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Remove collaborator</AlertDialogTitle>
							<AlertDialogDescription>
								Are you sure you want to remove <strong>{removingMember?.name}</strong>? They will no longer be
								able to manage your agents.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
							<AlertDialogAction variant="destructive" onClick={handleRemoveMember} disabled={removing}>
								{removing && <LoaderIcon className="animate-spin" />}
								Remove
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</CardContent>
		</Card>
	);
}

const THEME_OPTIONS = [
	{ value: "light", label: "Light", icon: SunIcon },
	{ value: "dark", label: "Dark", icon: MoonIcon },
	{ value: "system", label: "System", icon: MonitorIcon },
] as const;

function ThemeCard() {
	const { theme, setTheme } = useTheme();

	return (
		<Card>
			<CardHeader>
				<CardTitle>Appearance</CardTitle>
				<CardDescription>
					Choose how the application looks. Select a theme or follow your system preference.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="grid grid-cols-3 gap-3 sm:max-w-md">
					{THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
						<button
							key={value}
							type="button"
							onClick={() => setTheme(value)}
							className={`flex flex-col items-center gap-2 rounded-md border p-4 transition-colors ${
								theme === value
									? "border-primary bg-primary/5 text-foreground"
									: "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
							}`}
						>
							<Icon className="size-5" />
							<span className="text-sm font-medium">{label}</span>
						</button>
					))}
				</div>
			</CardContent>
		</Card>
	);
}
