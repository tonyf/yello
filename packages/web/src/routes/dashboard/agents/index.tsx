import { createFileRoute, Link } from "@tanstack/react-router";
import { LoaderIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
import { EditAgentDialog } from "@/components/agents/edit-agent-dialog";
import { RemoveAgentDialog } from "@/components/agents/remove-agent-dialog";
import type { Agent, Scope } from "@/components/agents/types";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useAgents, useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});

function AgentsPage() {
	const { data: session } = authClient.useSession();
	const { data: agents = [], isPending: agentsLoading } = useAgents();
	const { data: scopesData, isPending: scopesLoading } = useMeScopes();

	const [showCreateDialog, setShowCreateDialog] = useState(false);
	const [createScope, setCreateScope] = useState("personal");
	const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
	const [removingAgent, setRemovingAgent] = useState<Agent | null>(null);

	if (agentsLoading || scopesLoading || !session) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	const scopes = scopesData?.scopes ?? [];
	const userHandle = (session.user as { username?: string | null }).username;

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex items-center justify-between">
				<div>
					<h1 className="display text-2xl">Agents</h1>
					<p className="text-sm text-muted-foreground">
						{agents.length} agent{agents.length !== 1 ? "s" : ""}
					</p>
				</div>
				<Button
					onClick={() => {
						setCreateScope("personal");
						setShowCreateDialog(true);
					}}
				>
					<PlusIcon className="size-4" />
					Create Agent
				</Button>
			</div>

			<AgentsGroupedSections
				agents={agents}
				scopes={scopes}
				onEdit={setEditingAgent}
				onRemove={setRemovingAgent}
				onCreate={(scope) => {
					setCreateScope(scope);
					setShowCreateDialog(true);
				}}
			/>

			<CreateAgentDialog
				open={showCreateDialog}
				onOpenChange={setShowCreateDialog}
				scopes={scopes}
				userHandle={userHandle}
				initialScope={createScope}
			/>

			<EditAgentDialog agent={editingAgent} onClose={() => setEditingAgent(null)} />

			<RemoveAgentDialog agent={removingAgent} onClose={() => setRemovingAgent(null)} />
		</div>
	);
}

function hasManagingRole(role: string) {
	return role.split(",").some((part) => {
		const trimmed = part.trim();
		return trimmed === "owner" || trimmed === "admin";
	});
}

export function AgentsGroupedSections({
	agents,
	scopes,
	onEdit,
	onRemove,
	onCreate,
}: {
	agents: Agent[];
	scopes: Scope[];
	onEdit: (agent: Agent) => void;
	onRemove: (agent: Agent) => void;
	onCreate: (scope: string) => void;
}) {
	const orgScopesById = new Map(
		scopes
			.filter((scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization")
			.map((scope) => [scope.id, scope]),
	);
	const personalAgents = agents.filter((agent) => agent.owner?.type === "user");
	const orgGroups = new Map<
		string,
		{
			title: string;
			ownerHandle: string | null;
			settingsSlug: string | null;
			canManage: boolean;
			teamsById: Record<string, string>;
			agents: Agent[];
		}
	>();
	for (const scope of orgScopesById.values()) {
		orgGroups.set(scope.id, {
			title: scope.name,
			ownerHandle: scope.slug,
			settingsSlug: scope.slug,
			canManage: hasManagingRole(scope.role),
			teamsById: Object.fromEntries((scope.teams ?? []).map((team) => [team.id, team.name])),
			agents: [],
		});
	}

	for (const agent of agents) {
		if (agent.owner?.type !== "organization") continue;
		const key = agent.owner.organizationId;
		const scope = orgScopesById.get(agent.owner.organizationId);
		const group = orgGroups.get(key) ?? {
			title: agent.owner.name,
			ownerHandle: agent.ownerHandle,
			settingsSlug: scope?.slug ?? null,
			canManage: scope ? hasManagingRole(scope.role) : false,
			teamsById: Object.fromEntries((scope?.teams ?? []).map((team) => [team.id, team.name])),
			agents: [],
		};
		group.agents.push(agent);
		orgGroups.set(key, group);
	}

	const sections = [
		{
			key: "personal",
			title: "Your agents",
			ownerHandle: personalAgents[0]?.ownerHandle ?? null,
			canManage: true,
			agents: personalAgents,
		},
		...Array.from(orgGroups.entries()).map(([key, group]) => ({ key, ...group })),
	];

	return (
		<div className="grid gap-8">
			{sections.map((section) => (
				<section key={section.key} className="grid gap-3">
					<div className="flex items-center justify-between gap-3">
						<div>
							<h2 className="text-base font-semibold">{section.title}</h2>
							<p className="text-sm text-muted-foreground">
								{section.agents.length} agent{section.agents.length !== 1 ? "s" : ""}
							</p>
						</div>
						<div className="flex items-center gap-2">
							{"settingsSlug" in section && section.settingsSlug && (
								<Button asChild variant="outline" size="sm">
									<Link to="/dashboard/organizations/$slug" params={{ slug: section.settingsSlug }}>
										<SettingsIcon className="size-4" />
										Settings
									</Link>
								</Button>
							)}
							{section.canManage && (
								<Button variant="outline" size="sm" onClick={() => onCreate(section.key)}>
									<PlusIcon className="size-4" />
									Create agent
								</Button>
							)}
						</div>
					</div>
					<AgentsTable
						agents={section.agents}
						isAdmin={section.canManage}
						onEdit={onEdit}
						onRemove={onRemove}
						ownerHandle={section.ownerHandle}
						teamsById={"teamsById" in section ? section.teamsById : undefined}
					/>
				</section>
			))}
		</div>
	);
}
