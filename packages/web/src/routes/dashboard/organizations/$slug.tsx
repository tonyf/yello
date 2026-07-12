import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useCustomer } from "autumn-js/react";
import { Building2Icon, LoaderIcon, PlusIcon, TrashIcon, UserMinusIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Agent, OrganizationTeam, Scope } from "@/components/agents/types";
import { BillingScopeCard, ORG_PLAN_ID, runWithAutumnBillingScope } from "@/components/billing/billing-scope-card";
import {
	hasOrganizationRole,
	organizationRoles,
	PendingInvitations,
	ROLE_META,
	ROLES,
	type Role,
} from "@/components/organizations/pending-invitations";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import {
	type OrganizationDetails,
	queryKeys,
	useAgents,
	useBillingSummary,
	useMeScopes,
	useOrganizationDetails,
	useUpdateAgent,
} from "@/lib/queries";

export const Route = createFileRoute("/dashboard/organizations/$slug")({
	component: OrgSettingsPage,
});

type OrganizationScope = Extract<Scope, { type: "organization" }>;

type OrgMember = OrganizationDetails["members"][number];
type OrgInvitation = OrganizationDetails["invitations"][number];
type OrgDetails = OrganizationDetails;

const NO_TEAM = "none";

function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

function currentHashTab() {
	if (typeof window === "undefined") return "overview";
	return window.location.hash === "#billing" ? "billing" : "overview";
}

export { hasOrganizationRole };

function OrgSettingsPage() {
	const { slug } = Route.useParams();
	const queryClient = useQueryClient();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const viewerId = session?.user.id;
	const { data: scopesData, isPending: scopesPending } = useMeScopes(viewerId);
	const { data: agents = [], isPending: agentsPending } = useAgents({
		enabled: !!session?.user.id,
		viewerId: session?.user.id,
	});
	const scope = scopesData?.scopes.find(
		(item): item is OrganizationScope => item.type === "organization" && item.slug === slug,
	);
	const [tab, setTab] = useState(currentHashTab);

	useEffect(() => {
		setTab(currentHashTab());
	}, []);

	const {
		data: organization,
		isPending: organizationPending,
		error: organizationError,
	} = useOrganizationDetails(slug, viewerId, !!scope);

	function refreshOrg() {
		queryClient.invalidateQueries({ queryKey: queryKeys.organizations.detail(slug) });
		queryClient.invalidateQueries({ queryKey: queryKeys.scopes.me() });
	}

	if (sessionPending || scopesPending || agentsPending || (scope && organizationPending)) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (!scope) {
		return (
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<Card>
					<CardHeader>
						<CardTitle>Organization unavailable</CardTitle>
						<CardDescription>You are not a member of this organization or it does not exist.</CardDescription>
					</CardHeader>
					<CardFooter>
						<Button asChild variant="outline">
							<Link to="/dashboard/account">Back to account</Link>
						</Button>
					</CardFooter>
				</Card>
			</div>
		);
	}

	if (organizationError || !organization) {
		return (
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<Card>
					<CardHeader>
						<CardTitle>Failed to load organization</CardTitle>
						<CardDescription>{organizationError?.message ?? "Try again later."}</CardDescription>
					</CardHeader>
				</Card>
			</div>
		);
	}

	const canManage = scope.canManage;
	const isOwner = hasOrganizationRole(scope.role, "owner");
	const teams = organization.teams ?? scope.teams;

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="min-w-0">
					<h1 className="text-2xl font-semibold tracking-tight">{organization.name}</h1>
					<p className="font-mono text-sm text-muted-foreground">@{organization.slug}</p>
				</div>
				<Badge variant="secondary" className="w-fit capitalize">
					{scope.role}
				</Badge>
			</div>

			<OrganizationActivationCallout scope={scope} canManage={canManage} />

			<Tabs value={tab} onValueChange={setTab} className="gap-5">
				<TabsList className="flex-wrap">
					<TabsTrigger value="overview">Overview</TabsTrigger>
					<TabsTrigger value="members">Members</TabsTrigger>
					<TabsTrigger value="teams">Teams</TabsTrigger>
					<TabsTrigger value="billing">Billing</TabsTrigger>
					<TabsTrigger value="danger">Danger zone</TabsTrigger>
				</TabsList>

				<TabsContent value="overview">
					<OrgOverviewCard organization={organization} />
				</TabsContent>
				<TabsContent value="members">
					<OrgMembersCard
						organizationId={organization.id}
						members={organization.members}
						invitations={organization.invitations}
						canManage={canManage}
						isOwner={isOwner}
						onChanged={refreshOrg}
					/>
				</TabsContent>
				<TabsContent value="teams">
					<OrgTeamsCard
						organizationId={organization.id}
						teams={teams}
						agents={agents}
						canManage={canManage}
						onChanged={refreshOrg}
					/>
				</TabsContent>
				<TabsContent value="billing">
					<BillingScopeCard scope={scope} canManage={canManage} />
				</TabsContent>
				<TabsContent value="danger">
					<OrgDangerZone organization={organization} isOwner={isOwner} />
				</TabsContent>
			</Tabs>
		</div>
	);
}

function OrgOverviewCard({ organization }: { organization: OrgDetails }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Overview</CardTitle>
				<CardDescription>Organization profile and public handle</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-6">
				<div className="flex items-center gap-4">
					<Avatar className="size-16 rounded-lg">
						{organization.logo && <AvatarImage src={organization.logo} alt={organization.name} />}
						<AvatarFallback className="rounded-lg text-lg">
							{organization.logo ? null : initials(organization.name)}
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0">
						<p className="truncate font-medium">{organization.name}</p>
						<p className="truncate font-mono text-sm text-muted-foreground">@{organization.slug}</p>
					</div>
				</div>
				<Separator />
				<div className="grid gap-3 text-sm">
					<div className="grid gap-1">
						<span className="text-muted-foreground">Slug</span>
						<code className="w-fit rounded bg-muted px-2 py-1 font-mono text-xs">@{organization.slug}</code>
					</div>
					<Button asChild variant="outline" className="w-fit">
						<Link to="/u/$slug" params={{ slug: organization.slug }}>
							View public profile
						</Link>
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}

export function OrganizationActivationCallout({ scope, canManage }: { scope: OrganizationScope; canManage: boolean }) {
	const { data: summary, isLoading, error } = useBillingSummary(scope.id);
	const { attach, refetch } = useCustomer();
	const queryClient = useQueryClient();
	const [activating, setActivating] = useState(false);

	if (!canManage || isLoading || error || !summary || summary.enabled === false || summary.available === false) {
		return null;
	}
	if (summary.plan?.id === ORG_PLAN_ID) {
		return null;
	}

	async function handleActivate() {
		setActivating(true);
		try {
			await runWithAutumnBillingScope(scope, () =>
				attach({ planId: ORG_PLAN_ID, organizationId: scope.id } as Parameters<typeof attach>[0]),
			);
			await refetch();
			await queryClient.invalidateQueries({ queryKey: queryKeys.billing.summary(scope.id) });
			toast.success("Organization activated");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to activate organization");
		} finally {
			setActivating(false);
		}
	}

	return (
		<Alert>
			<Building2Icon className="size-4" />
			<AlertTitle>Activate this organization</AlertTitle>
			<AlertDescription>
				The Org plan is required before this organization can create org-owned agents, invite members, or create
				teams.
			</AlertDescription>
			<AlertAction>
				<Button size="sm" onClick={handleActivate} disabled={activating}>
					{activating && <LoaderIcon className="animate-spin" />}
					Activate
				</Button>
			</AlertAction>
		</Alert>
	);
}

export function OrgMembersCard({
	organizationId,
	members,
	invitations,
	canManage,
	isOwner,
	onChanged,
}: {
	organizationId: string;
	members: OrgMember[];
	invitations: OrgInvitation[];
	canManage: boolean;
	isOwner: boolean;
	onChanged?: () => void;
}) {
	const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
	const [removingMember, setRemovingMember] = useState<OrgMember | null>(null);
	const [removing, setRemoving] = useState(false);
	const pendingInvitations = invitations.filter((invitation) => (invitation.status ?? "pending") === "pending");
	const assignableRoles = isOwner ? ROLES : ROLES.filter((role) => role !== "owner");

	async function handleRoleChange(member: OrgMember, role: Role) {
		if (role === member.role) return;
		setUpdatingMemberId(member.id);
		const { error } = await authClient.organization.updateMemberRole({
			memberId: member.id,
			role,
			organizationId,
		});
		setUpdatingMemberId(null);
		if (error) {
			toast.error(error.message ?? "Failed to update role");
			return;
		}
		toast.success("Role updated");
		onChanged?.();
	}

	async function handleRemoveMember() {
		if (!removingMember) return;
		setRemoving(true);
		const { error } = await authClient.organization.removeMember({
			memberIdOrEmail: removingMember.id,
			organizationId,
		});
		setRemoving(false);
		if (error) {
			toast.error(error.message ?? "Failed to remove member");
			return;
		}
		toast.success("Member removed");
		setRemovingMember(null);
		onChanged?.();
	}

	return (
		<div className="grid gap-6">
			<Card>
				<CardHeader>
					<div className="flex items-start justify-between gap-4">
						<div className="space-y-1.5">
							<CardTitle>Members</CardTitle>
							<CardDescription>Human members of this organization</CardDescription>
						</div>
						{canManage && (
							<InviteMemberDialog
								organizationId={organizationId}
								roles={assignableRoles}
								onInvited={onChanged}
							/>
						)}
					</div>
				</CardHeader>
				<CardContent>
					<div className="rounded-lg border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Name</TableHead>
									<TableHead>Email</TableHead>
									<TableHead>Role</TableHead>
									<TableHead className="hidden sm:table-cell">Joined</TableHead>
									{canManage && (
										<TableHead className="w-20">
											<span className="sr-only">Actions</span>
										</TableHead>
									)}
								</TableRow>
							</TableHeader>
							<TableBody>
								{members.map((member) => {
									const roles = organizationRoles(member.role);
									const displayedRoles = roles.length > 0 ? roles : (["member"] as const);
									const targetIsOwner = roles.includes("owner");
									const canChangeRole = canManage && (isOwner || !targetIsOwner);
									const canRemoveMember = canManage && (isOwner || !targetIsOwner);
									return (
										<TableRow key={member.id}>
											<TableCell>
												<div className="flex items-center gap-3">
													<Avatar size="default">
														{member.user.image && (
															<AvatarImage src={member.user.image} alt={member.user.name} />
														)}
														<AvatarFallback>{initials(member.user.name)}</AvatarFallback>
													</Avatar>
													<span className="truncate font-medium">{member.user.name}</span>
												</div>
											</TableCell>
											<TableCell className="text-muted-foreground">{member.user.email}</TableCell>
											<TableCell>
												{canChangeRole ? (
													<div className="grid gap-2">
														{roles.length > 1 && (
															<div className="flex flex-wrap gap-1">
																{displayedRoles.map((role) => {
																	const meta = ROLE_META[role];
																	return (
																		<Badge
																			key={role}
																			variant={meta.variant}
																			className="gap-1 capitalize"
																		>
																			{meta.icon}
																			{meta.label}
																		</Badge>
																	);
																})}
															</div>
														)}
														<Select
															value={roles.length === 1 ? roles[0] : undefined}
															onValueChange={(value) => handleRoleChange(member, value as Role)}
															disabled={updatingMemberId === member.id}
														>
															<SelectTrigger aria-label={`Role for ${member.user.name}`} size="sm">
																<SelectValue placeholder="Change role" />
															</SelectTrigger>
															<SelectContent>
																{assignableRoles.map((item) => (
																	<SelectItem key={item} value={item}>
																		{ROLE_META[item].label}
																	</SelectItem>
																))}
															</SelectContent>
														</Select>
													</div>
												) : (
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
												)}
											</TableCell>
											<TableCell className="hidden text-muted-foreground sm:table-cell">
												{new Date(member.createdAt).toLocaleDateString()}
											</TableCell>
											{canRemoveMember && (
												<TableCell>
													<Button variant="ghost" size="icon-sm" onClick={() => setRemovingMember(member)}>
														<UserMinusIcon className="size-4 text-destructive" />
														<span className="sr-only">Remove {member.user.name}</span>
													</Button>
												</TableCell>
											)}
											{canManage && !canRemoveMember && <TableCell />}
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				</CardContent>
				{!canManage && (
					<CardFooter className="border-t px-6 py-4">
						<p className="text-sm text-muted-foreground">Only owners and admins can manage members.</p>
					</CardFooter>
				)}
			</Card>

			{canManage && pendingInvitations.length > 0 && (
				<Card>
					<CardContent className="grid gap-4 pt-6">
						<PendingInvitations
							organizationId={organizationId}
							invitations={pendingInvitations}
							canManage={canManage}
							isOwner={isOwner}
							onChanged={onChanged}
						/>
					</CardContent>
				</Card>
			)}

			<AlertDialog open={!!removingMember} onOpenChange={(open) => !open && setRemovingMember(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Remove member?</AlertDialogTitle>
						<AlertDialogDescription>
							{removingMember?.user.name} will lose access to this organization.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={handleRemoveMember} disabled={removing}>
							{removing && <LoaderIcon className="animate-spin" />}
							Remove member
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function InviteMemberDialog({
	organizationId,
	roles,
	onInvited,
}: {
	organizationId: string;
	roles: readonly Role[];
	onInvited?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<Role>("member");
	const [inviting, setInviting] = useState(false);

	async function handleInvite(e: React.FormEvent) {
		e.preventDefault();
		const trimmedEmail = email.trim();
		if (!trimmedEmail) return;
		setInviting(true);
		const { error } = await authClient.organization.inviteMember({
			email: trimmedEmail,
			role,
			organizationId,
		});
		setInviting(false);
		if (error) {
			toast.error(error.message ?? "Failed to send invitation");
			return;
		}
		toast.success(`Invitation sent to ${trimmedEmail}`);
		setEmail("");
		setRole("member");
		setOpen(false);
		onInvited?.();
	}

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button size="sm">
					<UserPlusIcon className="size-4" />
					Invite
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Invite member</DialogTitle>
					<DialogDescription>Send an organization invitation by email.</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleInvite} className="grid gap-4">
					<div className="grid gap-2">
						<Label htmlFor="invite-email">Email</Label>
						<Input
							id="invite-email"
							type="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							placeholder="colleague@example.com"
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="invite-role">Role</Label>
						<Select value={role} onValueChange={(value) => setRole(value as Role)}>
							<SelectTrigger id="invite-role" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{roles.map((item) => (
									<SelectItem key={item} value={item}>
										{ROLE_META[item].label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={inviting}>
							Cancel
						</Button>
						<Button type="submit" disabled={inviting || !email.trim()}>
							{inviting && <LoaderIcon className="animate-spin" />}
							Send invitation
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export function OrgTeamsCard({
	organizationId,
	teams,
	agents,
	canManage,
	onChanged,
}: {
	organizationId: string;
	teams: OrganizationTeam[];
	agents: Agent[];
	canManage: boolean;
	onChanged?: () => void;
}) {
	const queryClient = useQueryClient();
	const updateAgent = useUpdateAgent();
	const [deletingTeam, setDeletingTeam] = useState<OrganizationTeam | null>(null);
	const [deleting, setDeleting] = useState(false);
	const orgAgents = agents.filter(
		(agent) => agent.owner?.type === "organization" && agent.owner.organizationId === organizationId,
	);
	const teamsById = Object.fromEntries(teams.map((team) => [team.id, team.name]));
	const teamCounts = new Map<string, number>();
	for (const agent of orgAgents) {
		if (!agent.teamId) continue;
		teamCounts.set(agent.teamId, (teamCounts.get(agent.teamId) ?? 0) + 1);
	}
	const unassignedCount = orgAgents.filter((agent) => !agent.teamId).length;

	async function handleDeleteTeam() {
		if (!deletingTeam) return;
		setDeleting(true);
		const { error } = await authClient.organization.removeTeam({
			teamId: deletingTeam.id,
			organizationId,
		});
		setDeleting(false);
		if (error) {
			toast.error(error.message ?? "Failed to delete team");
			return;
		}
		toast.success("Team deleted");
		setDeletingTeam(null);
		onChanged?.();
		queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
	}

	async function handleAssignAgent(agent: Agent, value: string) {
		const teamId = value === NO_TEAM ? null : value;
		try {
			await updateAgent.mutateAsync({ userId: agent.userId, patch: { teamId } });
			toast.success("Agent team updated");
			queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to update agent team");
		}
	}

	return (
		<div className="grid gap-6">
			<Card>
				<CardHeader>
					<div className="flex items-start justify-between gap-4">
						<div className="space-y-1.5">
							<CardTitle>Teams</CardTitle>
							<CardDescription>Display groups for people and organization-owned agents</CardDescription>
						</div>
						{canManage && <CreateTeamDialog organizationId={organizationId} onCreated={onChanged} />}
					</div>
				</CardHeader>
				<CardContent className="grid gap-3">
					{teams.length === 0 ? (
						<div className="rounded-lg border border-dashed p-6 text-center">
							<UsersIcon className="mx-auto size-6 text-muted-foreground" />
							<p className="mt-2 text-sm text-muted-foreground">No teams yet.</p>
						</div>
					) : (
						teams.map((team) => (
							<div key={team.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
								<div className="min-w-0">
									<p className="truncate text-sm font-medium">{team.name}</p>
									<p className="text-xs text-muted-foreground">
										{teamCounts.get(team.id) ?? 0} agent{teamCounts.get(team.id) === 1 ? "" : "s"}
									</p>
								</div>
								{canManage && (
									<Button variant="ghost" size="icon-sm" onClick={() => setDeletingTeam(team)}>
										<TrashIcon className="size-4 text-destructive" />
										<span className="sr-only">Delete team</span>
									</Button>
								)}
							</div>
						))
					)}
					{unassignedCount > 0 && (
						<p className="text-xs text-muted-foreground">
							{unassignedCount} org-owned agent{unassignedCount === 1 ? "" : "s"} without a team.
						</p>
					)}
				</CardContent>
				{!canManage && (
					<CardFooter className="border-t px-6 py-4">
						<p className="text-sm text-muted-foreground">Only owners and admins can manage teams.</p>
					</CardFooter>
				)}
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Agent assignments</CardTitle>
					<CardDescription>Move organization-owned agents between teams</CardDescription>
				</CardHeader>
				<CardContent>
					{orgAgents.length === 0 ? (
						<p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
							This organization does not own any agents yet.
						</p>
					) : (
						<div className="rounded-lg border">
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Agent</TableHead>
										<TableHead>Team</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{orgAgents.map((agent) => (
										<TableRow key={agent.userId}>
											<TableCell>
												<div className="min-w-0">
													<p className="truncate font-medium">{agent.name}</p>
													{agent.username && (
														<p className="truncate font-mono text-xs text-muted-foreground">
															{agent.username}
														</p>
													)}
												</div>
											</TableCell>
											<TableCell>
												<Select
													value={agent.teamId ?? NO_TEAM}
													onValueChange={(value) => handleAssignAgent(agent, value)}
													disabled={!canManage || updateAgent.isPending}
												>
													<SelectTrigger aria-label={`Team for ${agent.name}`} size="sm">
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														<SelectItem value={NO_TEAM}>No team</SelectItem>
														{teams.map((team) => (
															<SelectItem key={team.id} value={team.id}>
																{teamsById[team.id]}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					)}
				</CardContent>
			</Card>

			<AlertDialog open={!!deletingTeam} onOpenChange={(open) => !open && setDeletingTeam(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete team?</AlertDialogTitle>
						<AlertDialogDescription>
							Agents assigned to {deletingTeam?.name} will become unassigned.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={handleDeleteTeam} disabled={deleting}>
							{deleting && <LoaderIcon className="animate-spin" />}
							Delete team
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function CreateTeamDialog({ organizationId, onCreated }: { organizationId: string; onCreated?: () => void }) {
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [creating, setCreating] = useState(false);

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		const teamName = name.trim();
		if (!teamName) return;
		setCreating(true);
		const { error } = await authClient.organization.createTeam({
			name: teamName,
			organizationId,
		});
		setCreating(false);
		if (error) {
			toast.error(error.message ?? "Failed to create team");
			return;
		}
		toast.success("Team created");
		setName("");
		setOpen(false);
		onCreated?.();
		queryClient.invalidateQueries({ queryKey: queryKeys.scopes.me() });
	}

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button size="sm">
					<PlusIcon className="size-4" />
					Create team
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Create team</DialogTitle>
					<DialogDescription>Add a display group for this organization.</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleCreate} className="grid gap-4">
					<div className="grid gap-2">
						<Label htmlFor="team-name">Name</Label>
						<Input
							id="team-name"
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder="Platform"
						/>
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={creating}>
							Cancel
						</Button>
						<Button type="submit" disabled={creating || !name.trim()}>
							{creating && <LoaderIcon className="animate-spin" />}
							Create team
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export function OrgDangerZone({ organization, isOwner }: { organization: OrgDetails; isOwner: boolean }) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const [deleting, setDeleting] = useState(false);

	async function handleDelete() {
		setDeleting(true);
		const { error } = await authClient.organization.delete({
			organizationId: organization.id,
		});
		setDeleting(false);
		if (error) {
			toast.error(error.message ?? "Failed to delete organization");
			return;
		}
		toast.success("Organization deleted");
		await queryClient.invalidateQueries({ queryKey: queryKeys.scopes.me() });
		router.navigate({ to: "/dashboard/account" });
	}

	return (
		<Card className="border-destructive/30">
			<CardHeader>
				<CardTitle className="text-destructive">Danger Zone</CardTitle>
				<CardDescription>Delete this organization and its organization-owned resources.</CardDescription>
			</CardHeader>
			<CardFooter className="border-t border-destructive/20 px-6 py-4">
				{isOwner ? (
					<AlertDialog>
						<AlertDialogTrigger asChild>
							<Button variant="destructive" disabled={deleting}>
								Delete organization
							</Button>
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete {organization.name}?</AlertDialogTitle>
								<AlertDialogDescription>
									This permanently deletes the organization. This action cannot be undone.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
								<AlertDialogAction variant="destructive" onClick={handleDelete} disabled={deleting}>
									{deleting && <LoaderIcon className="animate-spin" />}
									Delete organization
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				) : (
					<p className="text-sm text-muted-foreground">Only organization owners can delete this organization.</p>
				)}
			</CardFooter>
		</Card>
	);
}
