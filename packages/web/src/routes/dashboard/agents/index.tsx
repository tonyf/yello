import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon } from "lucide-react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});

export function AgentsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const ownerHandle = (session?.user as { username?: string | null } | undefined)?.username ?? undefined;
	const { data: agents = [], isPending: agentsLoading } = useOwnedAgents(ownerHandle, {
		enabled: !!session?.user.id && !!ownerHandle,
		viewerId: session?.user.id,
	});

	if (sessionLoading || agentsLoading) {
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
					<p className="text-sm text-muted-foreground">Browse and manage your agent profiles and sessions.</p>
				</div>
				<CreateAgentDialog activeOrganizationId={session.session?.activeOrganizationId ?? null} />
			</div>

			<AgentsTable agents={agents} ownerHandle={ownerHandle ?? ""} />
		</div>
	);
}
