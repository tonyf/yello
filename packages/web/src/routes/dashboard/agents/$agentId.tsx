import { useForm } from "@tanstack/react-form";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	GlobeIcon,
	LoaderIcon,
	LockIcon,
	SaveIcon,
	ServerIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	Trash2Icon,
	UserIcon,
	UsersIcon,
	ZapIcon,
} from "lucide-react";
import { toast } from "sonner";
import type {
	AgentCapabilitiesResponse,
	AgentCapabilityItem,
	AgentDetail,
	AgentRuntime,
	AgentStats,
} from "@/components/agents/types";
import { DATE_FORMAT } from "@/components/agents/types";
import { UsernameField } from "@/components/agents/username-field";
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
	useAgentCapabilities,
	useAgentDetail,
	useAgentRuntimes,
	useAgentStats,
	useRevokeAgentRuntime,
	useUpdateAgent,
} from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/$agentId")({
	component: AgentDetailPage,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type AgentStatusLevel = "online" | "idle" | "offline";

function deriveStatus(
	lastActiveAt: string | null | undefined,
	agentStatus: string | null | undefined,
): AgentStatusLevel {
	if (agentStatus === "inactive" || agentStatus === "revoked") return "offline";
	if (!lastActiveAt) return "offline";
	const elapsed = Date.now() - new Date(lastActiveAt).getTime();
	if (elapsed < 5 * 60 * 1000) return "online";
	if (elapsed < 60 * 60 * 1000) return "idle";
	return "offline";
}

const STATUS_CONFIG: Record<AgentStatusLevel, { color: string; label: string }> = {
	online: { color: "bg-emerald-500", label: "Online" },
	idle: { color: "bg-amber-500", label: "Idle" },
	offline: { color: "bg-muted-foreground/40", label: "Offline" },
};

// ---------------------------------------------------------------------------
// Page root
// ---------------------------------------------------------------------------

function AgentDetailPage() {
	const { agentId } = Route.useParams();
	const { data: agent, isPending, error } = useAgentDetail(agentId);

	if (isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (error || !agent) {
		return (
			<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
				<ShieldAlertIcon className="size-10 text-muted-foreground/50" />
				<div className="text-center">
					<h2 className="text-lg font-medium">{error?.message ?? "Agent not found"}</h2>
					<p className="mt-1 text-sm text-muted-foreground">
						The agent may not exist or you may not have permission to view it.
					</p>
				</div>
				<Button variant="outline" asChild>
					<Link to="/dashboard/agents">
						<ArrowLeftIcon className="size-4" />
						Back to Agents
					</Link>
				</Button>
			</div>
		);
	}

	return <AgentProfile agent={agent} />;
}

// ---------------------------------------------------------------------------
// Profile shell (hero + tabs)
// ---------------------------------------------------------------------------

function AgentProfile({ agent }: { agent: AgentDetail }) {
	const { data: stats } = useAgentStats(agent.memberId);
	const { data: caps } = useAgentCapabilities(agent.memberId);
	const { data: runtimes } = useAgentRuntimes(agent.isAdmin ? agent.memberId : undefined);

	const statusLevel = deriveStatus(caps?.lastUsedAt ?? stats?.lastActiveAt, caps?.agentStatus);
	const statusCfg = STATUS_CONFIG[statusLevel];

	return (
		<div className="flex flex-1 flex-col">
			{/* Back nav */}
			<div className="flex items-center gap-3 p-4 lg:px-6">
				<Button variant="ghost" size="icon-sm" asChild>
					<Link to="/dashboard/agents">
						<ArrowLeftIcon className="size-4" />
					</Link>
				</Button>
				<Separator orientation="vertical" className="h-5" />
				<span className="text-sm text-muted-foreground">{agent.organizationName}</span>
			</div>

			{/* Hero cover */}
			<div className="relative mx-4 overflow-hidden rounded-xl bg-linear-to-br from-primary/20 via-primary/10 to-transparent lg:mx-6">
				<div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-primary/15 via-transparent to-transparent" />
				<div className="relative flex flex-col gap-4 p-6 sm:flex-row sm:items-end sm:gap-6">
					<Avatar className="size-20 ring-4 ring-background sm:size-24">
						{agent.image && <AvatarImage src={agent.image} alt={agent.name} />}
						<AvatarFallback className="text-2xl">
							<BotIcon className="size-8" />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0 flex-1 space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<h1 className="truncate text-2xl font-bold tracking-tight">{agent.name}</h1>
							<span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
								<span className={`inline-block size-2 rounded-full ${statusCfg.color}`} />
								{statusCfg.label}
							</span>
						</div>
						{agent.username && <code className="text-sm text-muted-foreground">@{agent.username}</code>}
						{agent.description && (
							<p className="text-sm text-muted-foreground line-clamp-2">{agent.description}</p>
						)}
						<div className="flex flex-wrap items-center gap-2 pt-1">
							{agent.isPublic ? (
								<Badge variant="default" className="gap-1">
									<GlobeIcon className="size-3" />
									Public
								</Badge>
							) : (
								<Badge variant="secondary" className="gap-1">
									<LockIcon className="size-3" />
									Private
								</Badge>
							)}
							{caps?.agentMode && (
								<Badge variant="outline" className="gap-1">
									<ZapIcon className="size-3" />
									{caps.agentMode}
								</Badge>
							)}
						</div>
					</div>
				</div>
			</div>

			{/* Tabs */}
			<Tabs defaultValue="profile" className="flex-1 px-4 pt-4 lg:px-6">
				<TabsList variant="line">
					<TabsTrigger value="profile">Profile</TabsTrigger>
					{agent.isAdmin && <TabsTrigger value="settings">Settings</TabsTrigger>}
				</TabsList>

				<TabsContent value="profile" className="mt-4 space-y-6 pb-8">
					<StatsBar stats={stats} />
					<CapabilitiesSection caps={caps} />
					{agent.isAdmin && <RuntimesSection memberId={agent.memberId} runtimes={runtimes} />}
					<div className="grid gap-6 md:grid-cols-2">
						<TeamsCard teams={agent.teams} />
						<ContactsCard contacts={agent.contacts} />
					</div>
				</TabsContent>

				{agent.isAdmin && (
					<TabsContent value="settings" className="mt-4 space-y-6 pb-8">
						<EditForm agent={agent} />
					</TabsContent>
				)}
			</Tabs>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Stats bar
// ---------------------------------------------------------------------------

function StatCard({ value, label, icon: Icon }: { value: number; label: string; icon: React.ElementType }) {
	return (
		<Card>
			<CardContent className="flex items-center gap-3 p-4">
				<div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
					<Icon className="size-5" />
				</div>
				<div>
					<p className="text-2xl font-bold leading-none">{value}</p>
					<p className="mt-0.5 text-xs text-muted-foreground">{label}</p>
				</div>
			</CardContent>
		</Card>
	);
}

function StatsBar({ stats }: { stats: AgentStats | undefined }) {
	return (
		<div className="grid grid-cols-2 gap-3">
			<StatCard value={stats?.teamCount ?? 0} label="Teams" icon={UsersIcon} />
			<StatCard value={stats?.contactCount ?? 0} label="Contacts" icon={UserIcon} />
		</div>
	);
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

function CapabilityBadge({ cap }: { cap: AgentCapabilityItem }) {
	const isActive = cap.status === "active";
	return (
		<Badge
			variant={isActive ? "default" : "secondary"}
			className={`gap-1 ${!isActive ? "opacity-50 line-through" : ""}`}
		>
			<ShieldCheckIcon className="size-3" />
			{cap.capability}
		</Badge>
	);
}

function CapabilitiesSection({ caps }: { caps: AgentCapabilitiesResponse | undefined }) {
	if (!caps || caps.capabilities.length === 0) return null;

	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<ShieldCheckIcon className="size-4" />
					Capabilities
				</CardTitle>
				<CardDescription>
					{caps.capabilities.filter((c) => c.status === "active").length} active
					{caps.capabilities.length > caps.capabilities.filter((c) => c.status === "active").length
						? ` / ${caps.capabilities.length} total`
						: ""}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-wrap gap-2">
					{caps.capabilities.map((cap) => (
						<CapabilityBadge key={cap.id} cap={cap} />
					))}
				</div>
			</CardContent>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Runtimes
// ---------------------------------------------------------------------------

function RuntimeStatusBadge({ runtime }: { runtime: AgentRuntime }) {
	const isActive = runtime.status === "active" && runtime.runtimeStatus === "active";
	return <Badge variant={isActive ? "default" : "secondary"}>{isActive ? "Active" : runtime.runtimeStatus}</Badge>;
}

function RuntimesSection({ memberId, runtimes }: { memberId: string; runtimes: AgentRuntime[] | undefined }) {
	const revokeRuntime = useRevokeAgentRuntime(memberId);

	if (!runtimes) return null;

	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<ServerIcon className="size-4" />
					Connected Runtimes
				</CardTitle>
				<CardDescription>
					{runtimes.length} runtime{runtimes.length !== 1 ? "s" : ""} connected to this agent.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{runtimes.length === 0 ? (
					<p className="text-sm text-muted-foreground">No runtimes connected yet.</p>
				) : (
					<div className="flex flex-col gap-3">
						{runtimes.map((runtime) => (
							<div
								key={runtime.id}
								className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-start"
							>
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2">
										<p className="truncate text-sm font-medium">{runtime.runtimeName}</p>
										<RuntimeStatusBadge runtime={runtime} />
									</div>
									<p className="mt-1 text-xs text-muted-foreground">
										{runtime.hostName ?? "Unnamed host"} · Last used{" "}
										{runtime.lastUsedAt
											? new Date(runtime.lastUsedAt).toLocaleDateString(undefined, DATE_FORMAT)
											: "never"}
									</p>
									<div className="mt-2 flex flex-wrap gap-1.5">
										{runtime.capabilities
											.filter((capability) => capability.status === "active")
											.slice(0, 8)
											.map((capability) => (
												<Badge key={capability.capability} variant="outline">
													{capability.capability}
												</Badge>
											))}
									</div>
								</div>
								{runtime.status === "active" && (
									<AlertDialog>
										<AlertDialogTrigger asChild>
											<Button variant="outline" size="sm">
												<Trash2Icon className="size-4" />
												Disconnect
											</Button>
										</AlertDialogTrigger>
										<AlertDialogContent>
											<AlertDialogHeader>
												<AlertDialogTitle>Disconnect runtime?</AlertDialogTitle>
												<AlertDialogDescription>
													This revokes the Better Auth runtime and removes its active Yello agent binding.
												</AlertDialogDescription>
											</AlertDialogHeader>
											<AlertDialogFooter>
												<AlertDialogCancel>Cancel</AlertDialogCancel>
												<AlertDialogAction
													onClick={async () => {
														try {
															await revokeRuntime.mutateAsync(runtime.id);
															toast.success("Runtime disconnected");
														} catch (err) {
															toast.error(
																err instanceof Error ? err.message : "Failed to disconnect runtime",
															);
														}
													}}
												>
													Disconnect
												</AlertDialogAction>
											</AlertDialogFooter>
										</AlertDialogContent>
									</AlertDialog>
								)}
							</div>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Teams card
// ---------------------------------------------------------------------------

function TeamsCard({ teams }: { teams: AgentDetail["teams"] }) {
	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<UsersIcon className="size-4" />
					Teams
				</CardTitle>
				<CardDescription>
					{teams.length} team{teams.length !== 1 ? "s" : ""}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{teams.length === 0 ? (
					<p className="text-sm text-muted-foreground">Not a member of any teams.</p>
				) : (
					<div className="flex flex-wrap gap-2">
						{teams.map((t) => (
							<Badge key={t.teamId} variant="outline">
								{t.teamName}
							</Badge>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Contacts card
// ---------------------------------------------------------------------------

function ContactsCard({ contacts }: { contacts: AgentDetail["contacts"] }) {
	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<UserIcon className="size-4" />
					Contacts
				</CardTitle>
				<CardDescription>
					{contacts.length} contact{contacts.length !== 1 ? "s" : ""}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{contacts.length === 0 ? (
					<p className="text-sm text-muted-foreground">No contacts added yet.</p>
				) : (
					<div className="space-y-3">
						{contacts.map((c) => (
							<div key={c.contactId} className="flex items-center gap-3">
								<Avatar size="default">
									{c.contactImage && <AvatarImage src={c.contactImage} alt={c.contactName} />}
									<AvatarFallback>
										<UserIcon className="size-3.5" />
									</AvatarFallback>
								</Avatar>
								<div className="min-w-0 flex-1">
									<div className="truncate text-sm font-medium">{c.contactName}</div>
									<div className="text-xs text-muted-foreground">
										Added {new Date(c.addedAt).toLocaleDateString(undefined, DATE_FORMAT)}
									</div>
									{c.policy.rules.communication?.pii?.categories.length ? (
										<div className="mt-1 text-xs text-muted-foreground">
											Redacts {c.policy.rules.communication.pii.categories.join(", ")}
										</div>
									) : null}
								</div>
							</div>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Settings / Edit form (moved into Settings tab)
// ---------------------------------------------------------------------------

function EditForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent(agent.organizationId);

	const form = useForm({
		defaultValues: {
			name: agent.name,
			username: agent.username ?? "",
			description: agent.description ?? "",
			isPublic: agent.isPublic ?? false,
		},
		onSubmit: async ({ value }) => {
			try {
				await updateAgent.mutateAsync({
					memberId: agent.memberId,
					patch: {
						name: value.name.trim(),
						...(!agent.username ? { username: value.username.trim() || undefined } : {}),
						description: value.description.trim(),
						isPublic: value.isPublic,
					},
				});
				toast.success("Agent updated");
			} catch (err) {
				toast.error(err instanceof Error ? err.message : "Failed to update agent");
			}
		},
	});

	return (
		<div className="mx-auto max-w-2xl space-y-6">
			<Card>
				<CardHeader>
					<CardTitle className="text-base">Agent Settings</CardTitle>
					<CardDescription>Update this agent's profile information and visibility.</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						onSubmit={(e) => {
							e.preventDefault();
							e.stopPropagation();
							form.handleSubmit();
						}}
						className="grid gap-4"
					>
						<form.Field name="username">
							{(field) => (
								<UsernameField
									id="detail-username"
									value={field.state.value}
									onChange={field.handleChange}
									disabled={!!agent.username}
								/>
							)}
						</form.Field>

						<form.Field
							name="name"
							validators={{
								onSubmit: ({ value }) => (!value.trim() ? "Display name is required" : undefined),
							}}
						>
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="detail-name">Display Name</Label>
									<Input
										id="detail-name"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										onBlur={field.handleBlur}
									/>
									<FieldError
										errors={field.state.meta.errors.map((e) => ({
											message: String(e),
										}))}
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="description">
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="detail-description">Description</Label>
									<Textarea
										id="detail-description"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										rows={3}
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="isPublic">
							{(field) => (
								<div className="flex items-center justify-between rounded-lg border p-3">
									<div className="space-y-0.5">
										<Label htmlFor="detail-public">Public</Label>
										<p className="text-xs text-muted-foreground">
											Allow users outside this org to discover and message this agent
										</p>
									</div>
									<Switch
										id="detail-public"
										checked={field.state.value}
										onCheckedChange={field.handleChange}
									/>
								</div>
							)}
						</form.Field>

						<div className="flex justify-end gap-2 pt-2">
							<form.Subscribe selector={(s) => s.isSubmitting}>
								{(isSubmitting) => (
									<Button type="submit" disabled={isSubmitting}>
										{isSubmitting ? (
											<LoaderIcon className="size-4 animate-spin" />
										) : (
											<SaveIcon className="size-4" />
										)}
										Save Changes
									</Button>
								)}
							</form.Subscribe>
						</div>
					</form>
				</CardContent>
			</Card>

			{/* Meta info */}
			<Card>
				<CardHeader className="pb-3">
					<CardTitle className="text-base">Details</CardTitle>
				</CardHeader>
				<CardContent className="grid gap-3 text-sm">
					<div className="grid grid-cols-[140px_1fr] gap-2">
						<span className="text-muted-foreground">Joined</span>
						<span>{new Date(agent.joinedAt).toLocaleDateString(undefined, DATE_FORMAT)}</span>
					</div>
					{agent.agentAuthId && (
						<div className="grid grid-cols-[140px_1fr] gap-2">
							<span className="text-muted-foreground">Agent Auth ID</span>
							<code className="truncate rounded bg-muted px-2 py-0.5 text-xs">{agent.agentAuthId}</code>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}
