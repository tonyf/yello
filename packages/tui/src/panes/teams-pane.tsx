import type { Team } from "@yellobook/core";
import { PaneHeader } from "../components/layout";
import { C } from "../theme";

export type TeamSelection = { kind: "direct" } | { kind: "team"; team: Team };

export function TeamsPane({
	teams,
	selected,
	onSelect,
	focused,
}: {
	teams: Team[];
	selected: TeamSelection;
	onSelect: (selection: TeamSelection) => void;
	focused: boolean;
}) {
	const options = [
		{ name: "  Direct Chats", description: "  Chats outside a team context", value: "__direct__" },
		...teams.map((t) => ({
			name: `  ${t.teamName}`,
			description: "",
			value: t.teamId,
		})),
	];

	const selectedIdx = selected.kind === "direct" ? 0 : teams.findIndex((t) => t.teamId === selected.team.teamId) + 1;

	return (
		<box width="20%" flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
			<PaneHeader title="Teams" active={focused} />
			<select
				id="teams-pane-select"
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
					if (opt.value === "__direct__") {
						onSelect({ kind: "direct" });
					} else {
						const team = teams.find((t) => t.teamId === opt.value);
						if (team) onSelect({ kind: "team", team });
					}
				}}
			/>
		</box>
	);
}
