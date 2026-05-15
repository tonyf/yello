import type { Agent } from "@yellobook/core";
import { PaneHeader } from "../components/layout";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

export function AgentsPane({
	agents,
	selectedAgent,
	onSelect,
	focused,
	orgSlug,
	runtimeStatuses,
}: {
	agents: Agent[];
	selectedAgent: Agent | null;
	onSelect: (agent: Agent) => void;
	focused: boolean;
	orgSlug: string | null | undefined;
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

	const options = agents.map((a) => ({
		name: a.name,
		description: [
			runtimeStatuses?.[a.userId] ? `[${runtimeStatuses[a.userId]}]` : null,
			a.username ? formatAgentHandle(orgSlug, a.username) : (a.description ?? ""),
		]
			.filter(Boolean)
			.join(" "),
		value: a.userId,
	}));

	const selectedIdx = selectedAgent ? agents.findIndex((a) => a.userId === selectedAgent.userId) : 0;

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
					const agent = agents.find((a) => a.userId === opt.value);
					if (agent) onSelect(agent);
				}}
			/>
		</box>
	);
}
