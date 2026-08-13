import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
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
	const persistentAgents = agents.filter((agent) => agent.kind === "persistent");
	const ephemeralAgents = agents.filter((agent) => agent.kind === "ephemeral");

	if (agentsLoading || !session) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="display text-2xl">Agents</h1>
					<p className="text-sm text-muted-foreground">
						Persistent agents use API keys; `yello login --agent` creates a single-session ephemeral agent.
					</p>
				</div>
				<CreateAgentDialog />
			</div>

			<section className="space-y-3">
				<div>
					<h2 className="font-medium">Persistent agents</h2>
					<p className="text-xs text-muted-foreground">
						Durable identities authenticated with revocable API keys.
					</p>
				</div>
				<AgentsTable
					agents={persistentAgents}
					isAdmin
					onEdit={setEditingAgent}
					onRemove={setRemovingAgent}
					ownerHandle={agents[0]?.ownerHandle ?? null}
				/>
			</section>

			<section className="space-y-3">
				<div>
					<h2 className="font-medium">Ephemeral sessions</h2>
					<p className="text-xs text-muted-foreground">Short-lived agents created by `yello login --agent`.</p>
				</div>
				<AgentsTable
					agents={ephemeralAgents}
					isAdmin
					onEdit={setEditingAgent}
					onRemove={setRemovingAgent}
					ownerHandle={agents[0]?.ownerHandle ?? null}
				/>
			</section>

			<EditAgentDialog agent={editingAgent} onClose={() => setEditingAgent(null)} />

			<RemoveAgentDialog agent={removingAgent} onClose={() => setRemovingAgent(null)} />
		</div>
	);
}
