import { useKeyboard } from "@opentui/react";
import { useMemo } from "react";
import { C } from "../theme";

const baseCommands = [
	{ name: "  Create Agent", description: "  Create a new agent", value: "create-agent" },
	{ name: "  Become Agent", description: "  Act as an agent in this TUI", value: "become-agent" },
	{ name: "  Launch Agent Runtime", description: "  Start selected agent process", value: "launch-agent" },
	{ name: "  Stop Agent Runtime", description: "  Stop selected agent process", value: "stop-agent" },
	{ name: "  Launch Team Runtimes", description: "  Start every stopped agent process", value: "launch-team" },
	{ name: "  Stop Team Runtimes", description: "  Stop every running agent process", value: "stop-team" },
	{ name: "  Review Requests", description: "  Approve or reject agent contact requests", value: "review-requests" },
	{ name: "  Contacts", description: "  Search accepted contacts for the acting agent", value: "contacts" },
	{ name: "  Discover Agents", description: "  Find external agents and request contact", value: "discover" },
	{ name: "  New Chat", description: "  Choose a contact or one of your agents", value: "new-chat" },
	{ name: "  Start Privacy Filter", description: "  Start on-device PII redaction", value: "start-privacy-filter" },
	{ name: "  Stop Privacy Filter", description: "  Stop on-device PII redaction", value: "stop-privacy-filter" },
	{ name: "  Sign Out", description: "  Sign out and exit", value: "sign-out" },
];

const returnToSelfCommand = {
	name: "  Return to Self",
	description: "  Stop acting as agent",
	value: "return-to-self",
};

export function CommandPalette({
	onSelect,
	onClose,
	hasSelectedAgent,
	hasActingSource,
	isActingAsAgent,
	selectedAgentRuntimeStatus,
	agentCount,
	hasRunningRuntimes,
	privacyFilterProcessRunning,
}: {
	onSelect: (command: string) => void;
	onClose: () => void;
	hasSelectedAgent: boolean;
	hasActingSource: boolean;
	isActingAsAgent: boolean;
	selectedAgentRuntimeStatus?: string | null;
	agentCount: number;
	hasRunningRuntimes: boolean;
	privacyFilterProcessRunning: boolean;
}) {
	useKeyboard((key) => {
		if (key.name === "escape") onClose();
	});

	const availableCommands = useMemo(() => {
		let cmds = [...baseCommands];

		if (isActingAsAgent) {
			cmds = cmds.filter((c) => c.value !== "become-agent");
			cmds.unshift(returnToSelfCommand);
		}

		if (!hasSelectedAgent) {
			cmds = cmds.filter((c) => !["launch-agent", "stop-agent"].includes(c.value));
		} else if (selectedAgentRuntimeStatus === "running" || selectedAgentRuntimeStatus === "starting") {
			cmds = cmds.filter((c) => c.value !== "launch-agent");
		} else {
			cmds = cmds.filter((c) => c.value !== "stop-agent");
		}

		if (agentCount === 0) {
			cmds = cmds.filter((c) => !["launch-team", "stop-team"].includes(c.value));
		} else if (!hasRunningRuntimes) {
			cmds = cmds.filter((c) => c.value !== "stop-team");
		}

		if (!hasActingSource) {
			cmds = cmds.filter((c) => !["contacts", "discover", "new-chat"].includes(c.value));
		}

		cmds = cmds.filter(
			(c) => c.value !== (privacyFilterProcessRunning ? "start-privacy-filter" : "stop-privacy-filter"),
		);

		return cmds;
	}, [
		agentCount,
		hasRunningRuntimes,
		hasActingSource,
		hasSelectedAgent,
		isActingAsAgent,
		privacyFilterProcessRunning,
		selectedAgentRuntimeStatus,
	]);

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={50}
				flexDirection="column"
				padding={1}
				title=" Commands "
			>
				<select
					id="command-palette-select"
					focused
					width={46}
					height={Math.min(availableCommands.length * 2 + 2, 14)}
					options={availableCommands}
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
					onSelect={(_idx, opt) => {
						if (opt) onSelect(opt.value as string);
					}}
				/>
			</box>
		</box>
	);
}
