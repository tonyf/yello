import type { Chat, ChatStreamEvent } from "@yellobook/core";
import { useEffect, useRef, useState } from "react";
import { type ChatPresenceHeartbeat, startChatPresenceHeartbeat } from "../chat-presence";
import { PaneHeader } from "../components/layout";
import { RedactedText } from "../components/redacted-text";
import { useApi } from "../hooks/use-api";
import { useChatReveals } from "../hooks/use-chat-reveals";
import { guardTuiMessage } from "../lib/privacy-filter";
import { C } from "../theme";

export function MessagesPane({
	chat,
	focused,
	myAgentId,
	publishAgentPresence,
	canSend,
	readOnlyMessage,
	onRead,
	onError,
}: {
	chat: Chat | null;
	focused: boolean;
	myAgentId: string;
	publishAgentPresence: boolean;
	canSend: boolean;
	readOnlyMessage: string;
	canPersistReadCursor: boolean;
	onRead?: (chatId: string, seqNum: number) => void;
	onError?: (message: string | null) => void;
}) {
	const api = useApi();
	const reveals = useChatReveals(api, chat?.id ?? null);
	const [events, setEvents] = useState<ChatStreamEvent[]>([]);
	const [loading, setLoading] = useState(false);
	const [streamError, setStreamError] = useState<string | null>(null);
	const [sendError, setSendError] = useState<string | null>(null);
	const [composerText, setComposerText] = useState("");
	const sendingRef = useRef(false);
	const presenceRef = useRef<ChatPresenceHeartbeat | null>(null);

	useEffect(() => {
		setEvents([]);
		setStreamError(null);
		if (!chat) return;
		const abortController = new AbortController();
		let nextSeqNum = 0;
		setLoading(true);
		void (async () => {
			while (!abortController.signal.aborted) {
				try {
					for await (const event of api.readChatMessages(chat.id, {
						startIdx: nextSeqNum,
						signal: abortController.signal,
					})) {
						nextSeqNum = Math.max(nextSeqNum, event.seqNum + 1);
						setEvents((current) =>
							current.some((candidate) => candidate.seqNum === event.seqNum) ? current : [...current, event],
						);
						setLoading(false);
						onRead?.(chat.id, event.seqNum);
					}
					if (!abortController.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
				} catch (error) {
					if (abortController.signal.aborted) return;
					const message = error instanceof Error ? error.message : "Failed to read chat";
					setStreamError(message);
					setLoading(false);
					onError?.(message);
					return;
				}
			}
		})();
		return () => abortController.abort();
	}, [api, chat, onError, onRead]);

	useEffect(() => {
		if (!chat || !publishAgentPresence) return;
		const heartbeat = startChatPresenceHeartbeat(api, {
			chatId: chat.id,
			kind: "agent",
			getState: () => (sendingRef.current ? "active" : "idle"),
			onError: (message) => onError?.(`Presence unavailable: ${message}`),
		});
		presenceRef.current = heartbeat;
		return () => heartbeat.stop();
	}, [api, chat, onError, publishAgentPresence]);

	if (!chat) {
		return (
			<box flexGrow={1} flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
				<PaneHeader title="Messages" active={focused} />
				<box flexGrow={1} alignItems="center" justifyContent="center">
					<text fg={C.dim}>Select a chat to view messages</text>
				</box>
			</box>
		);
	}

	const peerId = chat.agentAId === myAgentId ? chat.agentBId : chat.agentAId;
	const selectedChat = chat;
	const visibleMessages = events.filter((event) => event.type === "message").slice(-40);

	async function handleSend() {
		const content = composerText.trim();
		if (!canSend || !content || sendingRef.current) return;
		sendingRef.current = true;
		setSendError(null);
		try {
			const guarded = await guardTuiMessage(api, selectedChat.id, myAgentId, content);
			await api.sendChatMessage(selectedChat.id, { content: guarded.text });
			setComposerText("");
			reveals.refresh();
		} catch (error) {
			const message = error instanceof Error ? error.message : "Message send failed";
			setSendError(message);
			onError?.(message);
		} finally {
			sendingRef.current = false;
			void presenceRef.current?.beat();
		}
	}

	return (
		<box flexGrow={1} flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
			<PaneHeader title={`Chat with ${peerId}`} active={focused} />
			{streamError && <text fg={C.error}> {streamError}</text>}
			{loading && visibleMessages.length === 0 && <text fg={C.muted}> Loading messages…</text>}
			<box flexGrow={1} paddingLeft={1} paddingRight={1} flexDirection="column" gap={0}>
				{visibleMessages.map((event) => {
					if (event.type !== "message") return null;
					const isMe = event.message.fromAgentId === myAgentId;
					return (
						<box key={event.seqNum} flexDirection="column">
							<text>
								<b fg={isMe ? C.brand : C.accent}>{isMe ? "You" : peerId}</b>
								<span fg={C.dim}> {new Date(event.message.signature.createdAt).toLocaleTimeString()}</span>
							</text>
							<text fg={C.text}>
								<RedactedText content={event.message.content} reveals={reveals} />
							</text>
						</box>
					);
				})}
			</box>
			{sendError && <text fg={C.error}> {sendError}</text>}
			<box paddingLeft={1} paddingRight={1} height={1}>
				{canSend ? (
					<input
						id="chat-composer"
						focused={focused}
						placeholder="Type a message..."
						flexGrow={1}
						value={composerText}
						onInput={setComposerText}
						onSubmit={() => void handleSend()}
					/>
				) : (
					<text fg={C.dim}>{readOnlyMessage}</text>
				)}
			</box>
		</box>
	);
}
