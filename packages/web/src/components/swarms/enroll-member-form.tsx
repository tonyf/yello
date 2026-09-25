import { useState } from "react";
import { toast } from "sonner";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useOwnedAgents } from "@/lib/queries";
import { useEnrollSwarmMember } from "@/lib/swarm-queries";

export function EnrollMemberForm({
	swarmId,
	viewerId,
	memberIds,
	onCancel,
}: {
	swarmId: string;
	viewerId: string | undefined;
	memberIds: string[];
	onCancel: () => void;
}) {
	const [search, setSearch] = useState("");
	const agents = useOwnedAgents(viewerId, { search: useDebouncedValue(search) });
	const enroll = useEnrollSwarmMember();
	const [selected, setSelected] = useState<string[]>([]);
	const [saving, setSaving] = useState(false);
	const [errors, setErrors] = useState<string[]>([]);
	// The server searches name, username, and description; members are removed from each loaded page.
	const eligible = (agents.data ?? []).filter((agent) => !memberIds.includes(agent.agentId));

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		setSaving(true);
		setErrors([]);
		const failures: string[] = [];
		const failedNames: string[] = [];
		let added = 0;

		for (const username of selected) {
			try {
				await enroll.mutateAsync({ swarmId, username });
				added++;
			} catch (error) {
				failedNames.push(username);
				failures.push(`${username}: ${error instanceof Error ? error.message : "Unable to add agent"}`);
			}
		}

		setSelected(failedNames);
		setErrors(failures);
		setSaving(false);

		if (added) toast.success(`${added} ${added === 1 ? "agent" : "agents"} added to the swarm.`);

		if (!failures.length) onCancel();
	}

	return (
		<form aria-label="Add swarm members" className="flex flex-col gap-3 rounded-lg border p-3" onSubmit={submit}>
			<label className="text-sm font-medium" htmlFor="swarm-agent-search">
				Add your agents
			</label>
			<Input
				id="swarm-agent-search"

				placeholder="Search name or username"
				value={search}
				onChange={(e) => setSearch(e.target.value)}
				disabled={saving}
			/>
			{agents.isPending ? (
				<output className="block text-sm text-muted-foreground">Loading your agents…</output>
			) : agents.isError && !agents.data ? (
				<div className="flex flex-col gap-2">
					<FieldError>{agents.error.message}</FieldError>
					<Button type="button" variant="outline" onClick={() => void agents.refetch()}>
						Try again
					</Button>
				</div>
			) : (
				<div className="flex max-h-64 flex-col overflow-y-auto">
					{eligible.map((agent) => (
						<SwarmMemberOption
							key={agent.agentId}
							agent={agent}
							selected={selected}
							saving={saving}
							setSelected={setSelected}
						/>
					))}
					{!eligible.length && !agents.hasNextPage && (
						<NoEligibleAgents searching={search.trim() !== ""} agents={agents} />
					)}
					<LoadMoreAgents agents={agents} className="mt-2 self-start" />
				</div>
			)}
			{errors.length > 0 && <FieldError>{errors.join(" · ")}</FieldError>}
			<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
				<Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={saving || !selected.length}>
					{saving ? "Adding…" : `Add${selected.length ? ` ${selected.length}` : " agents"}`}
				</Button>
			</div>
		</form>
	);
}

function NoEligibleAgents({ searching, agents }: { searching: boolean; agents: ReturnType<typeof useOwnedAgents> }) {
	return (
		<p className="py-3 text-sm text-muted-foreground">
			{searching
				? "No agents match your search."
				: agents.data?.length
					? "All your available agents are already members. Create an agent to add another."
					: "Create or connect an agent first, then add it to this swarm."}
		</p>
	);
}

function SwarmMemberOption({
	agent,
	selected,
	saving,
	setSelected,
}: {
	agent: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>[number];
	selected: string[];
	saving: boolean;
	setSelected: React.Dispatch<React.SetStateAction<string[]>>;
}) {
	return (
		<label
			key={agent.agentId}
			htmlFor={`swarm-pick-${agent.agentId}`}
			className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted"
		>
			<Checkbox
				id={`swarm-pick-${agent.agentId}`}
				checked={selected.includes(agent.username)}
				disabled={saving}
				onCheckedChange={(checked) =>
					setSelected((current) =>
						checked ? [...current, agent.username] : current.filter((name) => name !== agent.username),
					)
				}
			/>
			<span className="min-w-0">
				<span className="block text-sm font-medium break-words">{agent.name}</span>
				<span className="block font-mono text-xs text-muted-foreground break-all">{agent.username}</span>
			</span>
		</label>
	);
}
