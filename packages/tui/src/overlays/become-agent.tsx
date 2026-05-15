import { useKeyboard } from "@opentui/react";
import type { Agent } from "@yellobook/core";
import { useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

function EmptyState({ onClose }: { onClose: () => void }) {
	useKeyboard((key) => {
		if (key.name === "escape") onClose();
	});

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.border}
				backgroundColor={C.surface}
				width={50}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" Become Agent "
			>
				<text fg={C.muted}>No agents in this org. Create one first.</text>
				<text fg={C.dim}>esc close</text>
			</box>
		</box>
	);
}

function AgentPicker({ agents, onBecame, onClose }: { agents: Agent[]; onBecame: () => void; onClose: () => void }) {
	const api = useApi();
	const auth = useAuth();
	const [switching, setSwitching] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useKeyboard((key) => {
		if (key.name === "escape" && !switching) onClose();
	});

	const options = agents.map((a) => ({
		name: `  ${a.name}${a.username ? ` ${formatAgentHandle(auth.org?.slug, a.username)}` : ""}`,
		description: `  ${a.description ?? "No description"}`,
		value: a.userId,
	}));

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={60}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" Become Agent "
			>
				<text fg={C.muted}>Select an agent to act as:</text>
				{error && <text fg={C.error}>{error}</text>}
				<select
					id="become-agent-overlay-select"
					focused={!switching}
					width={54}
					height={Math.min(agents.length * 2 + 2, 14)}
					options={options}
					backgroundColor={C.surface}
					focusedBackgroundColor={C.surfaceHi}
					selectedBackgroundColor={C.surfaceHi}
					selectedTextColor={C.brand}
					textColor={C.text}
					descriptionColor={C.dim}
					selectedDescriptionColor={C.muted}
					wrapSelection
					showDescription
					onSelect={async (_idx, opt) => {
						if (!opt || switching || !auth.org) return;
						const agent = agents.find((a) => a.userId === opt.value);
						if (!agent) return;

						setSwitching(true);
						try {
							const key = await api.createApiKeyForAgent(agent.memberId);
							api.swapToAgentToken(key);

							const agentSession = await api.getSession();
							if (agentSession) {
								auth.setSession(agentSession);
							}

							auth.setActingAsAgent(agent);
							onBecame();
						} catch (err) {
							setSwitching(false);
							setError(err instanceof Error ? err.message : "unknown error");
						}
					}}
				/>
				<text fg={C.dim}>enter become agent · esc cancel</text>
			</box>
		</box>
	);
}

export function BecomeAgentOverlay({
	agents,
	onBecame,
	onClose,
}: {
	agents: Agent[];
	onBecame: () => void;
	onClose: () => void;
}) {
	if (agents.length === 0) {
		return <EmptyState onClose={onClose} />;
	}
	return <AgentPicker agents={agents} onBecame={onBecame} onClose={onClose} />;
}
