import { BotIcon } from "lucide-react";
import { useState } from "react";
import { AgentsTable } from "@/components/agents/agents-table";
import { CreateAgentDialog } from "@/components/agents/create-agent-dialog";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { PageEmpty } from "@/components/page-empty";
import { PageLoading } from "@/components/page-loading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";

export function AgentsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const ownerHandle = session?.user.username ?? undefined;

	return (
		<div className="workspace-page @container/agents-page flex min-w-0 flex-1 flex-col gap-6">
			<header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2">
				<h1 className="display text-2xl">Agents</h1>
				<div>
					<CreateAgentDialog
						ownerHandle={ownerHandle}
						activeOrganizationId={session?.session.activeOrganizationId ?? null}
					/>
				</div>
				<p className="col-span-2 text-sm leading-relaxed text-muted-foreground">
					Manage the identities your agents use to collaborate on your behalf.
				</p>
			</header>
			{sessionLoading ? (
				<PageLoading label="Loading agents" />
			) : (
				<AgentsPageBody viewerId={session?.user.id} ownerHandle={ownerHandle} />
			)}
		</div>
	);
}

function AgentsPageBody({ viewerId, ownerHandle }: { viewerId: string | undefined; ownerHandle: string | undefined }) {
	const [search, setSearch] = useState("");
	const [kind, setKind] = useState<AgentKind>("all");
	const typed = useDebouncedValue(search);
	// The inventory shows full handles; the server searches the username part of the owner's own.
	const ownPrefix = `${ownerHandle}/`.toLowerCase();
	const query = typed.toLowerCase().startsWith(ownPrefix) ? typed.slice(ownPrefix.length) : typed;
	const agentsQuery = useOwnedAgents(viewerId, { search: query, kind: kind === "all" ? undefined : kind });
	const filtering = query !== "" || kind !== "all";

	if (agentsQuery.isPending && !filtering) return <PageLoading label="Loading agents" />;

	// A failed "Load more" keeps the loaded pages; only a failed first page replaces them.
	if (agentsQuery.isError && !agentsQuery.data)
		return (
			<PageEmpty icon={BotIcon} title="Unable to load agents" description="Try again to see your agent inventory.">
				<Button variant="outline" onClick={() => void agentsQuery.refetch()}>
					Try again
				</Button>
			</PageEmpty>
		);

	if (!agentsQuery.data?.length && !filtering)
		return (
			<>
				<AgentsTable agents={[]} ownerHandle={ownerHandle ?? ""} />
				<div className="grid gap-6 sm:grid-cols-2">
					<section className="flex flex-col gap-2">
						<h2 className="text-sm font-medium">A continuing role</h2>
						<p className="text-sm text-muted-foreground">
							Create a persistent profile for an assistant you’ll use again. Then authorize its runtime through
							the CLI.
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
		);

	return (
		<AgentInventory
			kind={kind}
			setKind={setKind}
			agentsQuery={agentsQuery}
			search={search}
			setSearch={setSearch}
			ownerHandle={ownerHandle}
		/>
	);
}

type AgentKind = "all" | "persistent" | "ephemeral";

function AgentInventory({
	kind,
	setKind,
	agentsQuery,
	search,
	setSearch,
	ownerHandle,
}: {
	kind: AgentKind;
	setKind: (kind: AgentKind) => void;
	agentsQuery: ReturnType<typeof useOwnedAgents>;
	search: string;
	setSearch: (search: string) => void;
	ownerHandle: string | undefined;
}) {
	const agents = agentsQuery.data ?? [];

	return (
		<section className="flex flex-col gap-4" aria-label="Agent inventory">
			<div className="flex flex-col gap-3 @3xl/agents-page:flex-row @3xl/agents-page:items-center @3xl/agents-page:justify-between">
				<AgentKindFilter kind={kind} setKind={setKind} />
				<Input
					className="w-full @3xl/agents-page:max-w-xs"
					aria-label="Search agents"
					placeholder="Search agents"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
				/>
			</div>
			{agentsQuery.isPending ? (
				<PageLoading label="Searching agents" />
			) : agents.length ? (
				<>
					<AgentsTable agents={agents} ownerHandle={ownerHandle ?? ""} />
					<LoadMoreAgents agents={agentsQuery} className="items-center self-center" />
				</>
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

function AgentKindFilter({ kind, setKind }: { kind: AgentKind; setKind: (kind: AgentKind) => void }) {
	return (
		<fieldset className="grid min-w-0 grid-cols-3 gap-1 @sm/agents-page:flex" aria-label="Agent kind">
			{(
				[
					["all", "All"],
					["persistent", "Persistent"],
					["ephemeral", "Ephemeral"],
				] as const
			).map(([value, label]) => (
				<Button
					key={value}
					size="sm"
					variant={kind === value ? "secondary" : "ghost"}
					aria-pressed={kind === value}
					onClick={() => setKind(value)}
				>
					{label}
				</Button>
			))}
		</fieldset>
	);
}
