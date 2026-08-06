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

function agentOptions(agents: OwnerScopeAgent[], runtimeStatuses?: Record<string, string>): AgentOption[] {
	return agents.map((agent) => ({
		name: agent.name,
		description: [
			runtimeStatuses?.[agent.agentId] ? `[${runtimeStatuses[agent.agentId]}]` : null,
			agent.username ? formatAgentHandle(agent.ownerHandle, agent.username) : (agent.description ?? ""),
		]
			.filter(Boolean)
			.join(" "),
		value: agent.agentId,
		agent,
	}));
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

	const options = agentOptions(agents, runtimeStatuses);

	const selectedIdx = selectedAgent ? options.findIndex((option) => option.value === selectedAgent.agentId) : 1;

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
