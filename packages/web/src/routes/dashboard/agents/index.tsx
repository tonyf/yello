import { createFileRoute } from "@tanstack/react-router";
import { BotIcon, LoaderIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
import { EditAgentDialog } from "@/components/agents/edit-agent-dialog";
import { RemoveAgentDialog } from "@/components/agents/remove-agent-dialog";
import type { Agent } from "@/components/agents/types";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useAgents, useEnrollmentKeys } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});

function AgentsPage() {
	const { data: activeOrg, isPending: orgPending } = authClient.useActiveOrganization();
	const { data: session } = authClient.useSession();

	const orgId = activeOrg?.id;

	const { data: agents = [], isPending: agentsLoading } = useAgents(orgId);
	const { data: enrollmentKeys = [] } = useEnrollmentKeys(orgId);

	const [showCreateDialog, setShowCreateDialog] = useState(false);
	const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
	const [removingAgent, setRemovingAgent] = useState<Agent | null>(null);

	const currentMembers = activeOrg?.members ?? [];
	const currentMember = currentMembers.find((m) => m.userId === session?.user?.id);
	const isAdmin = currentMember?.role === "owner" || currentMember?.role === "admin";

	if (orgPending || agentsLoading) {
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
					<BotIcon className="size-10 text-muted-foreground/50" />
					<h2 className="text-lg font-medium">No organization selected</h2>
					<p className="text-sm text-muted-foreground">
						Switch to an organization using the sidebar to manage agents.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex items-center justify-between">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">Agents</h1>
					<p className="text-sm text-muted-foreground">
						{agents.length} agent{agents.length !== 1 ? "s" : ""} in {activeOrg.name}
					</p>
				</div>
				{isAdmin && (
					<Button onClick={() => setShowCreateDialog(true)}>
						<PlusIcon className="size-4" />
						Create Agent
					</Button>
				)}
			</div>

			<AgentsTable
				agents={agents}
				isAdmin={isAdmin}
				onEdit={setEditingAgent}
				onRemove={setRemovingAgent}
				orgSlug={activeOrg.slug}
			/>

			<CreateAgentDialog
				open={showCreateDialog}
				onOpenChange={setShowCreateDialog}
				orgId={activeOrg.id}
				orgName={activeOrg.name}
				orgSlug={activeOrg.slug}
				enrollmentKeys={enrollmentKeys}
			/>

			<EditAgentDialog
				agent={editingAgent}
				onClose={() => setEditingAgent(null)}
				orgId={activeOrg.id}
				orgSlug={activeOrg.slug}
			/>

			<RemoveAgentDialog
				agent={removingAgent}
				orgId={activeOrg.id}
				orgName={activeOrg.name}
				onClose={() => setRemovingAgent(null)}
			/>
		</div>
	);
}
