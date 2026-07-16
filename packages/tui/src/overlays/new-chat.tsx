import { useKeyboard } from "@opentui/react";
import type { ChatDetail, Contact, OwnerScopeAgent } from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModalFrame, useModalSize } from "../components/modal-frame";
import { useApi } from "../hooks/use-api";
import {
	buildCreateChatRequest,
	type ChatPeer,
	contactChatPeer,
	sameOwnerChatPeers,
} from "../lib/relationship-workflow";
import { C } from "../theme";

type PeerOption = { name: string; description: string; value: string; peer?: ChatPeer };

export function NewChatOverlay({
	source,
	ownerScopeAgents,
	mode,
	humanUserId,
	initialPeer,
	onCreated,
	onClose,
}: {
	source: OwnerScopeAgent | null;
	ownerScopeAgents: OwnerScopeAgent[];
	mode: "human" | "agent";
	humanUserId: string | null;
	initialPeer?: ChatPeer;
	onCreated: (chat: ChatDetail, notice: string) => void;
	onClose: () => void;
}) {
	const api = useApi();
	const size = useModalSize(68);
	const [contacts, setContacts] = useState<Contact[]>([]);
	const [loading, setLoading] = useState(!!source);
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const initialPeerStarted = useRef(false);

	useKeyboard((key) => {
		if (key.name === "escape" && !creating) onClose();
	});

	useEffect(() => {
		if (!source) return;
		const sourceUserId = source.userId;
		let cancelled = false;
		setLoading(true);
		setError(null);
		async function loadContacts() {
			const all: Contact[] = [];
			let cursor: string | undefined;
			for (;;) {
				const page = await api.listContacts({ agentUserId: sourceUserId, limit: 100, cursor });
				all.push(...page.data);
				if (!page.page.hasMore || !page.page.cursor) return all;
				cursor = page.page.cursor;
			}
		}
		loadContacts()
			.then((result) => {
				if (!cancelled) setContacts(result);
			})
			.catch((err) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load contacts");
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [api, source]);

	const contactPeers = useMemo(() => contacts.flatMap((contact) => contactChatPeer(contact) ?? []), [contacts]);
	const internalPeers = useMemo(
		() => (source ? sameOwnerChatPeers(source, ownerScopeAgents) : []),
		[ownerScopeAgents, source],
	);

	const options = useMemo(() => {
		const result: PeerOption[] = [];
		if (contactPeers.length > 0) {
			result.push({ name: "Accepted contacts", description: "", value: "section:contacts" });
			result.push(
				...contactPeers.map((peer) => ({
					name: `  ${peer.name}`,
					description: peer.handle,
					value: `contact:${peer.userId}`,
					peer,
				})),
			);
		}
		if (internalPeers.length > 0) {
			result.push({ name: "Your agents", description: "same owner · no contact needed", value: "section:agents" });
			result.push(
				...internalPeers.map((peer) => ({
					name: `  ${peer.name}`,
					description: peer.handle,
					value: `agent:${peer.userId}`,
					peer,
				})),
			);
		}
		return result;
	}, [contactPeers, internalPeers]);

	const create = useCallback(
		async (peer: ChatPeer) => {
			if (!source || creating) return;
			setCreating(true);
			setError(null);
			try {
				const result = await api.createChat(buildCreateChatRequest({ mode, source, peer, humanUserId }));
				const chat = await api.getChatDetail(result.id);
				onCreated(chat, result.created ? "Chat created" : "Opened existing chat");
			} catch (err) {
				setError(err instanceof Error ? err.message : "Failed to open chat");
				setCreating(false);
			}
		},
		[api, creating, humanUserId, mode, onCreated, source],
	);

	useEffect(() => {
		if (!initialPeer || initialPeerStarted.current) return;
		initialPeerStarted.current = true;
		void create(initialPeer);
	}, [create, initialPeer]);

	return (
		<ModalFrame title="New Chat" width={size.width} tooSmall={size.tooSmall}>
			{source ? (
				<>
					<text fg={C.muted}>from {source.handle ?? source.name}</text>
					{error && <text fg={C.error}>{error}</text>}
					{loading ? (
						<text fg={C.muted}>Loading chat peers…</text>
					) : options.length === 0 ? (
						<text fg={C.muted}>No accepted contacts or same-owner agents are available.</text>
					) : (
						<select
							id="new-chat-peers"
							focused={!creating}
							width={size.innerWidth}
							height={Math.min(size.listHeight, Math.max(4, options.length * 2))}
							options={options}
							backgroundColor={C.surface}
							focusedBackgroundColor={C.surfaceHi}
							selectedBackgroundColor={C.surfaceHi}
							selectedTextColor={C.brand}
							textColor={C.text}
							descriptionColor={C.dim}
							selectedDescriptionColor={C.muted}
							showDescription={!size.compact}
							wrapSelection
							onSelect={(_index, option) => {
								const peer = (option as PeerOption | undefined)?.peer;
								if (peer) void create(peer);
							}}
						/>
					)}
					<text fg={C.dim}>{creating ? "Creating chat…" : "enter start chat · esc close"}</text>
				</>
			) : (
				<box flexDirection="column" gap={1}>
					<text fg={C.muted}>No manageable source agent.</text>
					<text fg={C.dim}>Create an agent or request owner access · esc close</text>
				</box>
			)}
		</ModalFrame>
	);
}
