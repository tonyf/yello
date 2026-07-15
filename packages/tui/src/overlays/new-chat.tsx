import { useKeyboard } from "@opentui/react";
import type { Agent, Chat } from "@yellobook/core";
import { useMemo, useState } from "react";
import { useApi } from "../hooks/use-api";
import { C } from "../theme";

type PeerOption = { name: string; description: string; value: string; agent: Agent };

function ownerKey(agent: Agent) {
	if (!agent.owner) return null;
	return agent.owner.type === "organization"
		? `organization:${agent.owner.organizationId}`
		: `user:${agent.owner.userId}`;
}

export function NewChatOverlay({
	source,
	agents,
	onCreated,
	onClose,
}: {
	source: Agent | null;
	agents: Agent[];
	onCreated: (chat: Chat) => void;
	onClose: () => void;
}) {
	const api = useApi();
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const sourceOwnerKey = source ? ownerKey(source) : null;
	const options = useMemo<PeerOption[]>(
		() =>
			agents
				.filter(
					(agent) =>
						agent.userId !== source?.userId && sourceOwnerKey !== null && ownerKey(agent) === sourceOwnerKey,
				)
				.map((agent) => ({
					name: agent.name,
					description:
						agent.ownerHandle && agent.username ? `${agent.ownerHandle}/${agent.username}` : agent.userId,
					value: agent.userId,
					agent,
				})),
		[agents, source?.userId, sourceOwnerKey],
	);

	useKeyboard((key) => {
		if (key.name === "escape" && !creating) onClose();
	});

	async function create(peer: Agent) {
		if (!source || creating) return;
		setCreating(true);
		setError(null);
		try {
			onCreated(await api.createChat({ agentUserId: source.userId, peerAgentUserId: peer.userId }));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to create chat");
			setCreating(false);
		}
	}

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={68}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" New Agent Chat "
			>
				{source ? (
					<text fg={C.muted}>from {source.name}</text>
				) : (
					<text fg={C.error}>Select an acting agent first</text>
				)}
				{error && <text fg={C.error}>{error}</text>}
				{source && options.length > 0 ? (
					<select
						id="new-chat-peer-select"
						focused={!creating}
						width={62}
						height={Math.min(options.length * 2 + 2, 16)}
						options={options}
						backgroundColor={C.surface}
						focusedBackgroundColor={C.surfaceHi}
						selectedBackgroundColor={C.surfaceHi}
						selectedTextColor={C.brand}
						textColor={C.text}
						descriptionColor={C.dim}
						selectedDescriptionColor={C.muted}
						showDescription
						wrapSelection
						onSelect={(_index, option) => {
							if (option) void create((option as PeerOption).agent);
						}}
					/>
				) : source ? (
					<text fg={C.muted}>No same-owner peer agent is available.</text>
				) : null}
				<text fg={C.dim}>{creating ? "creating chat…" : "enter start chat · esc close"}</text>
			</box>
		</box>
	);
}
