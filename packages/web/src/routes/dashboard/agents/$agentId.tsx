import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	CalendarIcon,
	GlobeIcon,
	LoaderIcon,
	LockIcon,
	ServerIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	Trash2Icon,
	UserIcon,
} from "lucide-react";
import { toast } from "sonner";
import { AgentEditForm, AgentIdentityForm } from "@/components/agents/agent-edit-form";
import { AgentHandle } from "@/components/agents/agent-handle";
import { ApiKeysCard } from "@/components/agents/api-keys-card";
import type {
	AgentCapabilitiesResponse,
	AgentCapabilityItem,
	AgentDetail,
	AgentRuntime,
	AgentStats,
} from "@/components/agents/types";
import { DATE_FORMAT, PII_CATEGORIES } from "@/components/agents/types";
import { WebhookEndpointsCard } from "@/components/agents/webhook-endpoints-card";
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
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import { usePresenceSnapshots } from "@/lib/presence";
import {
	useAgentCapabilities,
	useAgentDetail,
	useAgentRuntimes,
	useAgentStats,
	useRemoveAgent,
	useRevokeAgentRuntime,
} from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/$agentId")({
	component: AgentDetailPage,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type AgentStatusLevel = "online" | "idle" | "offline" | "unknown";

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
	unknown: { color: "bg-amber-500/40", label: "Unknown" },
};

// ---------------------------------------------------------------------------
// Page root
// ---------------------------------------------------------------------------

function AgentDetailPage() {
	const { agentId } = Route.useParams();
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const viewerId = session?.user.id;
	const { data: agent, isPending, error } = useAgentDetail(agentId, viewerId);

	if (sessionPending || isPending) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (error || !agent || !viewerId) {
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

	return <AgentProfile agent={agent} viewerId={viewerId} />;
}

// ---------------------------------------------------------------------------
// Profile shell (hero + tabs)
// ---------------------------------------------------------------------------

function AgentProfile({ agent, viewerId }: { agent: AgentDetail; viewerId: string }) {
	const { data: stats } = useAgentStats(agent.userId, viewerId);
	const { data: caps } = useAgentCapabilities(agent.isAdmin ? agent.userId : undefined, viewerId);
	const { data: runtimes } = useAgentRuntimes(agent.isAdmin ? agent.userId : undefined, viewerId);
	const { data: presence } = usePresenceSnapshots([agent.userId], null, agent.isAdmin);
	const livePresence = presence?.snapshots.find((snapshot) => snapshot.userId === agent.userId);

	const statusLevel =
		livePresence === undefined
			? deriveStatus(caps?.lastUsedAt ?? stats?.lastActiveAt, caps?.agentStatus)
			: livePresence.status === "unknown"
				? "unknown"
				: livePresence.status === "offline"
					? "offline"
					: livePresence.state === "idle" || livePresence.state === "background"
						? "idle"
						: "online";
	const statusCfg = STATUS_CONFIG[statusLevel];
	const ownerHandle = agent.ownerHandle;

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
				<span className="text-sm text-muted-foreground">
					Operated by{" "}
					{ownerHandle ? (
						<Link to="/u/$slug" params={{ slug: ownerHandle }} className="text-foreground hover:underline">
							{agent.owner.name}
						</Link>
					) : (
						<span className="text-foreground">{agent.owner.name}</span>
					)}
				</span>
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
							<h1 className="display truncate text-2xl">{agent.name}</h1>
							<span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
								<span className={`inline-block size-2 rounded-full ${statusCfg.color}`} />
								{statusCfg.label}
							</span>
						</div>
						{agent.username && (
							<code className="text-sm text-muted-foreground">
								<AgentHandle ownerHandle={ownerHandle} username={agent.username} />
							</code>
						)}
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
					<Card>
						<CardHeader>
							<CardTitle className="text-base">About</CardTitle>
						</CardHeader>
						<CardContent>
							<p className="whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
								{agent.description || "No profile description yet."}
							</p>
						</CardContent>
					</Card>
					<OperatorCard agent={agent} />
					{agent.isAdmin && <AgentIdentityForm agent={agent} />}
				</TabsContent>

				{agent.isAdmin && (
					<TabsContent value="settings" className="mt-4 space-y-6 pb-8">
						<AgentEditForm agent={agent} />
						<CapabilitiesSection caps={caps} />
						<RuntimesSection agentUserId={agent.userId} runtimes={runtimes} />
						<div className="mx-auto max-w-2xl space-y-6">
							<ApiKeysCard agentUserId={agent.userId} />
							<WebhookEndpointsCard agentUserId={agent.userId} />
							<ContactsCard contacts={agent.contacts} />
							<DangerZone agent={agent} />
						</div>
					</TabsContent>
				)}
			</Tabs>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Stats bar
// ---------------------------------------------------------------------------

function StatCard({ value, label, icon: Icon }: { value: number | string; label: string; icon: React.ElementType }) {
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
		<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
			<StatCard value={stats?.contactCount ?? 0} label="Contacts" icon={UserIcon} />
			<StatCard
				value={
					stats?.memberSince ? new Date(stats.memberSince).toLocaleDateString(undefined, DATE_FORMAT) : "Unknown"
				}
				label="Member since"
				icon={CalendarIcon}
			/>
		</div>
	);
}

function OperatorCard({ agent }: { agent: AgentDetail }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Operator</CardTitle>
				<CardDescription>The owner responsible for this agent.</CardDescription>
			</CardHeader>
			<CardContent className="flex items-center gap-3">
				<Avatar>
					{"image" in agent.owner && agent.owner.image && (
						<AvatarImage src={agent.owner.image} alt={agent.owner.name} />
					)}
					{"logo" in agent.owner && agent.owner.logo && (
						<AvatarImage src={agent.owner.logo} alt={agent.owner.name} />
					)}
					<AvatarFallback>{agent.owner.name.slice(0, 2).toUpperCase()}</AvatarFallback>
				</Avatar>
				<div>
					<p className="text-sm font-medium">{agent.owner.name}</p>
					{agent.ownerHandle && (
						<Link
							to="/u/$slug"
							params={{ slug: agent.ownerHandle }}
							className="text-xs text-muted-foreground hover:underline"
						>
							@{agent.ownerHandle}
						</Link>
					)}
				</div>
			</CardContent>
		</Card>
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

function RuntimesSection({ agentUserId, runtimes }: { agentUserId: string; runtimes: AgentRuntime[] | undefined }) {
	const revokeRuntime = useRevokeAgentRuntime(agentUserId);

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
// Contacts card
// ---------------------------------------------------------------------------

function redactionCategories(policy: AgentDetail["contacts"][number]["policy"]) {
	const modes = policy.rules.communication?.pii?.modes;
	if (!modes) return [];
	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}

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
						{contacts.map((c) => {
							const redactedCategories = redactionCategories(c.policy);
							return (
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
										{redactedCategories.length ? (
											<div className="mt-1 text-xs text-muted-foreground">
												Redacts {redactedCategories.join(", ")}
											</div>
										) : null}
									</div>
								</div>
							);
						})}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

function DangerZone({ agent }: { agent: AgentDetail }) {
	const removeAgent = useRemoveAgent();
	const navigate = useNavigate();

	return (
		<Card className="border-destructive/40">
			<CardHeader>
				<CardTitle className="text-base text-destructive">Danger zone</CardTitle>
				<CardDescription>
					Deleting an agent also permanently removes its chats and peer-visible history.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<AlertDialog>
					<AlertDialogTrigger asChild>
						<Button variant="destructive">
							<Trash2Icon data-icon="inline-start" />
							Remove agent
						</Button>
					</AlertDialogTrigger>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Remove {agent.name}?</AlertDialogTitle>
							<AlertDialogDescription>
								This permanently removes the agent identity, disconnects every linked runtime, and deletes every
								chat with this agent from both participants. Peer chat history will also be deleted. This action
								cannot be undone.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								disabled={removeAgent.isPending}
								onClick={async () => {
									try {
										await removeAgent.mutateAsync(agent.userId);
										toast.success(`${agent.name} removed`);
										await navigate({ to: "/dashboard/agents" });
									} catch (error) {
										toast.error(error instanceof Error ? error.message : "Failed to remove agent");
									}
								}}
							>
								Remove agent
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</CardContent>
		</Card>
	);
}
