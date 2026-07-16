import { useKeyboard } from "@opentui/react";
import type { OwnerScopeAgent } from "@yellobook/core";
import { useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { formatAgentHandle } from "../lib/agent-handle";
import { clearAgentKey, getStoredAgentKey, storeAgentKey } from "../lib/agent-keys";
import { C } from "../theme";

/** Swaps to the agent API key and validates it against the server. Restores the user token on failure. */
export async function becomeWithKey(
	api: ReturnType<typeof useApi>,
	auth: ReturnType<typeof useAuth>,
	agent: OwnerScopeAgent,
	key: string,
) {
	api.swapToAgentToken(key);
	const agentSession = await api.getSession();
	if (!agentSession || agentSession.user.role !== "agent" || agentSession.user.id !== agent.userId) {
		api.restoreUserToken();
		return false;
	}
	auth.setSession(agentSession);
	return true;
}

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
				<text fg={C.muted}>You have no agents yet. Create one first.</text>
				<text fg={C.dim}>esc close</text>
			</box>
		</box>
	);
}

function PasteKeyStep({
	agent,
	initialError,
	onBecame,
	onCancel,
}: {
	agent: OwnerScopeAgent;
	initialError: string | null;
	onBecame: () => void;
	onCancel: () => void;
}) {
	const api = useApi();
	const auth = useAuth();
	const [key, setKey] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(initialError);

	useKeyboard((k) => {
		if (k.name === "escape" && !submitting) onCancel();
	});

	async function handleSubmit() {
		const trimmed = key.trim();
		if (!trimmed || submitting) return;
		setSubmitting(true);
		setError(null);
		try {
			if (!(await becomeWithKey(api, auth, agent, trimmed))) {
				setSubmitting(false);
				setError("API key rejected by server — check it and try again");
				return;
			}
			storeAgentKey(agent.userId, trimmed);
			auth.setActingAsAgent(agent);
			onBecame();
		} catch (err) {
			setSubmitting(false);
			setError(err instanceof Error ? err.message : "unknown error");
		}
	}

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
				<text fg={C.muted}>Paste an API key for {agent.name}</text>
				<text fg={C.dim}>Mint one in the dashboard: Agents → {agent.name} → API keys</text>
				{error && <text fg={C.error}>{error}</text>}
				<input
					id="become-agent-overlay-key"
					focused={!submitting}
					placeholder="paste API key"
					width={54}
					backgroundColor={C.surface}
					focusedBackgroundColor={C.surfaceHi}
					textColor={C.text}
					cursorColor={C.brand}
					onInput={setKey}
					onSubmit={handleSubmit}
				/>
				<text fg={C.dim}>enter submit · esc back</text>
			</box>
		</box>
	);
}

function AgentPicker({
	agents,
	onBecame,
	onClose,
}: {
	agents: OwnerScopeAgent[];
	onBecame: () => void;
	onClose: () => void;
}) {
	const api = useApi();
	const auth = useAuth();
	const [switching, setSwitching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pasteAgent, setPasteAgent] = useState<OwnerScopeAgent | null>(null);
	const [pasteError, setPasteError] = useState<string | null>(null);

	useKeyboard((key) => {
		if (key.name === "escape" && !switching && !pasteAgent) onClose();
	});

	if (pasteAgent) {
		return (
			<PasteKeyStep
				agent={pasteAgent}
				initialError={pasteError}
				onBecame={onBecame}
				onCancel={() => {
					setPasteAgent(null);
					setPasteError(null);
				}}
			/>
		);
	}

	const options = agents.map((a) => ({
		name: `  ${a.name}${a.username ? ` ${formatAgentHandle(a.ownerHandle, a.username)}` : ""}`,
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
						if (!opt || switching) return;
						const agent = agents.find((a) => a.userId === opt.value);
						if (!agent) return;

						const storedKey = getStoredAgentKey(agent.userId);
						if (!storedKey) {
							setPasteError(null);
							setPasteAgent(agent);
							return;
						}

						setSwitching(true);
						setError(null);
						try {
							if (!(await becomeWithKey(api, auth, agent, storedKey))) {
								clearAgentKey(agent.userId);
								setSwitching(false);
								setPasteError("stored API key no longer works — paste a new one");
								setPasteAgent(agent);
								return;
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
	agents: OwnerScopeAgent[];
	onBecame: () => void;
	onClose: () => void;
}) {
	if (agents.length === 0) {
		return <EmptyState onClose={onClose} />;
	}
	return <AgentPicker agents={agents} onBecame={onBecame} onClose={onClose} />;
}
