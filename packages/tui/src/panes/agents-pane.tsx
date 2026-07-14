import type { OwnerScopeAgent } from "@yellobook/core";
import { PaneHeader } from "../components/layout";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

type AgentOption = {
	name: string;
	description: string;
	value: string;
	agent?: OwnerScopeAgent;
};

function ownerKey(agent: OwnerScopeAgent) {
	return agent.owner?.type === "user" ? "personal" : (agent.ownerHandle ?? "unknown");
}

function ownerLabel(agent: OwnerScopeAgent) {
	return agent.owner?.type === "user" ? "Personal" : (agent.ownerHandle ?? agent.owner?.name ?? "Unknown owner");
}

function groupedOptions(agents: OwnerScopeAgent[], runtimeStatuses?: Record<string, string>): AgentOption[] {
	const personal = agents.filter((agent) => ownerKey(agent) === "personal");
	const grouped = new Map<string, OwnerScopeAgent[]>();
	for (const agent of agents.filter((candidate) => ownerKey(candidate) !== "personal")) {
		const key = ownerKey(agent);
		grouped.set(key, [...(grouped.get(key) ?? []), agent]);
	}
	const groups = [
		...(personal.length ? [{ key: "personal", label: "Personal", agents: personal }] : []),
		...Array.from(grouped.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, values]) => ({ key, label: values[0] ? ownerLabel(values[0]) : key, agents: values })),
	];

	return groups.flatMap((group) => [
		{ name: group.label, description: "", value: `owner:${group.key}` },
		...group.agents.map((agent) => ({
			name: `  ${agent.name}`,
			description: [
				runtimeStatuses?.[agent.userId] ? `[${runtimeStatuses[agent.userId]}]` : null,
				agent.username ? formatAgentHandle(agent.ownerHandle, agent.username) : (agent.description ?? ""),
			]
				.filter(Boolean)
				.join(" "),
			value: agent.userId,
			agent,
		})),
	]);
}

export function AgentsPane({
	agents,
	selectedAgent,
	onSelect,
	focused,
	runtimeStatuses,
}: {
	agents: OwnerScopeAgent[];
	selectedAgent: OwnerScopeAgent | null;
	onSelect: (agent: OwnerScopeAgent) => void;
	focused: boolean;
	runtimeStatuses?: Record<string, string>;
}) {
	if (agents.length === 0) {
		return (
			<box width="20%" flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
				<PaneHeader title="Agents" active={focused} />
				<box flexGrow={1} paddingLeft={1} paddingTop={1}>
					<text fg={C.muted}>No agents yet</text>
				</box>
			</box>
		);
	}

	const options = groupedOptions(agents, runtimeStatuses);

	const selectedIdx = selectedAgent ? options.findIndex((option) => option.value === selectedAgent.userId) : 1;

	return (
		<box width="20%" flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
			<PaneHeader title="Agents" active={focused} />
			<select
				id="agents-pane-select"
				focused={focused}
				flexGrow={1}
				options={options}
				selectedIndex={selectedIdx >= 0 ? selectedIdx : 0}
				backgroundColor={C.surface}
				focusedBackgroundColor={C.surfaceHi}
				selectedBackgroundColor={C.surfaceHi}
				selectedTextColor={C.brand}
				textColor={C.text}
				descriptionColor={C.dim}
				selectedDescriptionColor={C.muted}
				showDescription
				wrapSelection
				itemSpacing={0}
				onChange={(_idx, opt) => {
					if (!opt) return;
					const option = opt as AgentOption;
					if (option.agent) onSelect(option.agent);
				}}
			/>
			{selectedAgent && (
				<box paddingLeft={1} paddingBottom={1}>
					<text fg={C.dim}>Operated by {selectedAgent.ownerHandle ?? "unknown"}</text>
				</box>
			)}
		</box>
	);
}
