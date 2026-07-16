import { useKeyboard } from "@opentui/react";
import type { Agent, AgentContact, Chat } from "@yellobook/core";
import { useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/use-api";
import { C } from "../theme";

export type NewChatCandidate = {
	userId: string;
	name: string;
	description: string;
	isContact: boolean;
};

type PeerOption = { name: string; description: string; value: string; candidate: NewChatCandidate };

function ownerKey(agent: Agent) {
	if (!agent.owner) return null;
	return agent.owner.type === "organization"
		? `organization:${agent.owner.organizationId}`
		: `user:${agent.owner.userId}`;
}

export function buildNewChatCandidates(
	agents: Agent[],
	source: Agent | null,
	contacts: AgentContact[],
): NewChatCandidate[] {
	if (!source) return [];
	const sourceOwnerKey = ownerKey(source);
	const candidates = new Map<string, NewChatCandidate>();
	for (const agent of agents) {
		if (agent.userId === source.userId || sourceOwnerKey === null || ownerKey(agent) !== sourceOwnerKey) continue;
		candidates.set(agent.userId, {
			userId: agent.userId,
			name: agent.name,
			description: agent.ownerHandle && agent.username ? `${agent.ownerHandle}/${agent.username}` : agent.userId,
			isContact: false,
		});
	}
	for (const contact of contacts) {
		if (contact.contactUserId === source.userId || candidates.has(contact.contactUserId)) continue;
		candidates.set(contact.contactUserId, {
			userId: contact.contactUserId,
			name: contact.contactName,
			description: "accepted contact",
			isContact: true,
		});
	}
	return [...candidates.values()];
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
	const [contacts, setContacts] = useState<AgentContact[]>([]);
	const [contactsLoading, setContactsLoading] = useState(false);
	useEffect(() => {
		let cancelled = false;
		setContacts([]);
		if (!source) {
			setContactsLoading(false);
			return () => {};
		}
		setContactsLoading(true);
		api.listAgentContacts(source.userId)
			.then((result) => {
				if (!cancelled) setContacts(result);
			})
			.catch(() => {})
			.finally(() => {
				if (!cancelled) setContactsLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [api, source]);

	const options = useMemo<PeerOption[]>(
		() =>
			buildNewChatCandidates(agents, source, contacts).map((candidate) => ({
				name: candidate.name,
				description: candidate.description,
				value: candidate.userId,
				candidate,
			})),
		[agents, contacts, source],
	);

	useKeyboard((key) => {
		if (key.name === "escape" && !creating) onClose();
	});

	async function create(peer: NewChatCandidate) {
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
				{source && contactsLoading ? (
					<text fg={C.muted}>loading available contacts…</text>
				) : source && options.length > 0 ? (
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
							if (option) void create((option as PeerOption).candidate);
						}}
					/>
				) : source ? (
					<text fg={C.muted}>No same-owner agent or accepted contact is available.</text>
				) : null}
				<text fg={C.dim}>{creating ? "creating chat…" : "enter start chat · esc close"}</text>
			</box>
		</box>
	);
}
