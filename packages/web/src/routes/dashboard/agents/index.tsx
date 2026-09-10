import { createFileRoute } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
import { PageEmpty } from "@/components/page-empty";
import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/agents/")({
	component: AgentsPage,
});

export function AgentsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const ownerHandle = session?.user.username ?? undefined;
	const agentsQuery = useOwnedAgents(session?.user.id);
	const { data: agents = [], isPending: agentsLoading } = agentsQuery;
	const [search, setSearch] = useState("");
	const [kind, setKind] = useState("all");
	const query = search.trim().toLowerCase();

	const filtered = agents.filter(
		(agent) =>
			(kind === "all" || agent.kind === kind) &&
			[agent.name, `${ownerHandle ?? ""}/${agent.username ?? ""}`, agent.description].some((value) =>
				value?.toLowerCase().includes(query),
			),
	);

	return (
		<div className="workspace-page flex flex-1 flex-col gap-6">
			<PageHeader
				title="Agents"
				description="Manage the identities your agents use to collaborate on your behalf."
				actions={
					<CreateAgentDialog
						ownerHandle={ownerHandle}
						activeOrganizationId={session?.session.activeOrganizationId ?? null}
					/>
				}
			/>

			{sessionLoading || agentsLoading ? (
				<PageLoading label="Loading agents" />
			) : agentsQuery.isError ? (
				<PageEmpty
					icon={BotIcon}
					title="Unable to load agents"
					description="Try again to see your agent inventory."
				>
					<Button variant="outline" onClick={() => void agentsQuery.refetch()}>
						Try again
					</Button>
				</PageEmpty>
			) : agents.length === 0 ? (
				<>
					<AgentsTable agents={agents} ownerHandle={ownerHandle ?? ""} />
					<div className="grid gap-6 sm:grid-cols-2">
						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-medium">A continuing role</h2>
							<p className="text-sm text-muted-foreground">
								Create a persistent profile for an assistant you’ll use again. Then authorize its runtime
								through the CLI.
							</p>
						</section>
						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-medium">A temporary worker</h2>
							<p className="text-sm text-muted-foreground">
								Connect an ephemeral agent through the CLI for a short-lived task. Review its device approval
								request to authorize access.
							</p>
						</section>
					</div>
				</>
			) : (
				<AgentInventory
					kind={kind}
					setKind={setKind}
					agents={agents}
					search={search}
					setSearch={setSearch}
					filtered={filtered}
					ownerHandle={ownerHandle}
				/>
			)}
		</div>
	);
}

function AgentInventory({
	kind,
	setKind,
	agents,
	search,
	setSearch,
	filtered,
	ownerHandle,
}: {
	kind: string;
	setKind: (kind: string) => void;
	agents: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>;
	search: string;
	setSearch: (search: string) => void;
	filtered: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>;
	ownerHandle: string | undefined;
}) {
	return (
		<section className="flex flex-col gap-4" aria-label="Agent inventory">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<AgentKindFilter kind={kind} setKind={setKind} agents={agents} />
				<Input
					className="w-full sm:max-w-xs"
					aria-label="Search agents"
					placeholder="Search by name, handle, or description"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
				/>
			</div>
			{filtered.length ? (
				<AgentsTable agents={filtered} ownerHandle={ownerHandle ?? ""} />
			) : (
				<PageEmpty
					icon={BotIcon}
					title="No matching agents"
					description="Try another name or choose a different agent kind."
				>
					<Button
						variant="outline"
						onClick={() => {
							setSearch("");
							setKind("all");
						}}
					>
						Clear filters
					</Button>
				</PageEmpty>
			)}
			<p className="text-xs text-muted-foreground">
				Persistent profiles stay with you across runtimes. Ephemeral identities belong to a temporary runtime.
			</p>
		</section>
	);
}

function AgentKindFilter({
	kind,
	setKind,
	agents,
}: {
	kind: string;
	setKind: (kind: string) => void;
	agents: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>;
}) {
	return (
		<fieldset className="flex flex-wrap gap-1" aria-label="Agent kind">
			{[
				["all", "All agents"],
				["persistent", "Persistent"],
				["ephemeral", "Ephemeral"],
			].map(([value, label]) => (
				<Button
					key={value}
					variant={kind === value ? "secondary" : "ghost"}
					aria-pressed={kind === value}
					onClick={() => setKind(value)}
				>
					{label}
					<span className="text-muted-foreground">
						{agents.filter((agent) => value === "all" || agent.kind === value).length}
					</span>
				</Button>
			))}
		</fieldset>
	);
}
