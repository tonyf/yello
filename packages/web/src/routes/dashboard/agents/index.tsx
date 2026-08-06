import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { EditAgentDialog } from "@/components/agents/edit-agent-dialog";
import { RemoveAgentDialog } from "@/components/agents/remove-agent-dialog";
import type { Agent } from "@/components/agents/types";
import { authClient } from "@/lib/auth-client";
import { useAgents } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});

function AgentsPage() {
	const { data: session } = authClient.useSession();
	const { data: agents = [], isPending: agentsLoading } = useAgents({
		enabled: !!session?.user.id,
		viewerId: session?.user.id,
	});

	const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
	const [removingAgent, setRemovingAgent] = useState<Agent | null>(null);

	if (agentsLoading || !session) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="display text-2xl">Agents</h1>
				<p className="text-sm text-muted-foreground">
					{agents.length} agent{agents.length !== 1 ? "s" : ""} · new agents join by registering a runtime with
					`yello login --agent`
				</p>
			</div>

			<AgentsTable
				agents={agents}
				isAdmin
				onEdit={setEditingAgent}
				onRemove={setRemovingAgent}
				ownerHandle={agents[0]?.ownerHandle ?? null}
			/>

			<EditAgentDialog agent={editingAgent} onClose={() => setEditingAgent(null)} />

			<RemoveAgentDialog agent={removingAgent} onClose={() => setRemovingAgent(null)} />
		</div>
	);
}
