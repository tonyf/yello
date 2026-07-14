import {
	type Chat,
	isChatControlS2Record,
	parseChatControlRecord,
	type S2Batch,
	type S2ChatAccess,
	type VerifiedChatMessage,
	verifyChatMessageRecord,
} from "@yellobook/core";
import { useEffect, useRef, useState } from "react";
import { type ChatPresenceHeartbeat, startChatPresenceHeartbeat } from "../chat-presence";
import { PaneHeader } from "../components/layout";
import { RedactedText } from "../components/redacted-text";
import { useApi } from "../hooks/use-api";
import { useChatReveals } from "../hooks/use-chat-reveals";
import { chatMessageBody, chatReadCursorBody } from "../lib/chat-participant";
import { getOrCreatePendingChatSend, type PendingChatSend, pendingChatSendKey } from "../lib/pending-send";
import { guardTuiMessage, invalidateChatPiiModes } from "../lib/privacy-filter";
import { runResilientS2Stream } from "../lib/s2-stream";
import { latestValidSeqNum } from "../lib/unread";
import { C } from "../theme";

export function MessagesPane({
	chat,
	focused,
	myUserId,
	publishAgentPresence,
	canSend,
	canPersistReadCursor,
	onRead,
	onError,
}: {
	chat: Chat | null;
	focused: boolean;
	myUserId: string;
	publishAgentPresence: boolean;
	canSend: boolean;
	canPersistReadCursor: boolean;
	onRead?: (chatId: string, seqNum: number) => void;
	onError?: (message: string | null) => void;
}) {
	const api = useApi();
	const reveals = useChatReveals(api, chat?.id ?? null);
	const [messages, setMessages] = useState<VerifiedChatMessage[]>([]);
	const [access, setAccess] = useState<S2ChatAccess | null>(null);
	const [loading, setLoading] = useState(false);
	const [accessError, setAccessError] = useState<string | null>(null);
	const [sendError, setSendError] = useState<string | null>(null);
	const [composerText, setComposerText] = useState("");
	const sendingRef = useRef(false);
	const pendingSendsRef = useRef(new Map<string, PendingChatSend>());
	const presenceHeartbeatRef = useRef<ChatPresenceHeartbeat | null>(null);
	const currentChatIdRef = useRef<string | null>(null);
	const lastMarkedReadSeqRef = useRef<number | null>(null);
	const refreshRevealsRef = useRef(reveals.refresh);
	refreshRevealsRef.current = reveals.refresh;

	useEffect(() => {
		if (!chat) {
			setMessages([]);
			setAccess(null);
			setLoading(false);
			setAccessError(null);
			setSendError(null);
			currentChatIdRef.current = null;
			return;
		}

		if (chat.id === currentChatIdRef.current) return;

		currentChatIdRef.current = chat.id;
		lastMarkedReadSeqRef.current = null;
		setMessages([]);
		setAccess(null);
		setLoading(true);
		setAccessError(null);
		setSendError(null);

		let cancelled = false;

		api.getS2ChatAccess(chat.id)
			.then((a) => {
				if (!cancelled) {
					setAccess(a);
					setLoading(false);
				}
			})
			.catch((error: unknown) => {
				if (!cancelled) {
					const message = error instanceof Error ? error.message : "Failed to open chat history";
					setAccessError(message);
					onError?.(message);
					setLoading(false);
				}
			});

		return () => {
			cancelled = true;
		};
	}, [chat, api, onError]);

	useEffect(() => {
		if (!access) return;

		const streamingChatId = currentChatIdRef.current;
		if (!streamingChatId) return;

		const abortController = new AbortController();

		void runResilientS2Stream({
			chatId: streamingChatId,
			getAccess: () => api.getS2ChatAccess(streamingChatId),
			signal: abortController.signal,
			onBatch: async (batch: S2Batch, acc: S2ChatAccess) => {
				const newMessages: VerifiedChatMessage[] = [];
				for (const record of batch.records) {
					// chat.control records are invalidation signals, not thread content.
					if (isChatControlS2Record(record)) {
						const signal = parseChatControlRecord(record);
						if (signal?.chatId === streamingChatId) {
							if (signal.event === "permission.grant.revoked") refreshRevealsRef.current();
							if (signal.event.startsWith("permission.") || signal.event === "policy.updated") {
								invalidateChatPiiModes(streamingChatId);
							}
						}
						continue;
					}
					const verified = await verifyChatMessageRecord(record, acc.verificationJwk);
					newMessages.push(verified);
				}
				if (abortController.signal.aborted) return;
				setMessages((prev) => {
					const merged = [...prev];
					for (const msg of newMessages) {
						if (!merged.some((message) => message.seqNum === msg.seqNum)) merged.push(msg);
					}
					merged.sort((a, b) => a.seqNum - b.seqNum);
					return merged;
				});
			},
		});

		return () => {
			abortController.abort();
		};
	}, [access, api.getS2ChatAccess]);

	// Viewing the chat marks it read: advance the server read cursor to the latest verified message
	// (same cursor update the web messenger issues when scrolled to the end).
	useEffect(() => {
		if (!chat || chat.id !== currentChatIdRef.current) return;
		// Messages from a previous chat can linger for one commit after switching; only count this chat's.
		const latest = latestValidSeqNum(messages.filter((m) => m.chatId === chat.id));
		if (latest === null) return;
		if (lastMarkedReadSeqRef.current !== null && lastMarkedReadSeqRef.current >= latest) return;
		lastMarkedReadSeqRef.current = latest;
		if (canPersistReadCursor) {
			api.updateChatReadCursor(chat.id, chatReadCursorBody(myUserId, latest)).catch((error: unknown) => {
				onError?.(error instanceof Error ? error.message : "Failed to update read cursor");
			});
		}
		onRead?.(chat.id, latest);
	}, [canPersistReadCursor, chat, messages, api, myUserId, onError, onRead]);

	useEffect(() => {
		if (!chat || !access || !publishAgentPresence) return;

		const heartbeat = startChatPresenceHeartbeat(api, {
			chatId: chat.id,
			kind: "agent",
			getState: () => (sendingRef.current ? "active" : "idle"),
			onError: (message) => onError?.(`Presence unavailable: ${message}`),
		});
		presenceHeartbeatRef.current = heartbeat;

		return () => {
			heartbeat.stop();
			if (presenceHeartbeatRef.current === heartbeat) {
				presenceHeartbeatRef.current = null;
			}
		};
	}, [chat, access, api, onError, publishAgentPresence]);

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

	const peerName = chat.userAId === myUserId ? chat.userBName : chat.userAName;
	const peerUsername = chat.userAId === myUserId ? chat.userBUsername : chat.userAUsername;
	const peerLabel = peerUsername ? `${peerName} (@${peerUsername})` : peerName;

	async function handleSend(text: string) {
		const trimmed = text.trim();
		if (!canSend) {
			setSendError("Become Agent to send messages from this identity");
			return;
		}
		if (!trimmed || !access || !chat || sendingRef.current) return;
		const pendingKey = pendingChatSendKey(chat.id, myUserId);
		setSendError(null);
		onError?.(null);
		sendingRef.current = true;
		void presenceHeartbeatRef.current?.beat();

		try {
			const pending = await getOrCreatePendingChatSend(pendingSendsRef.current.get(pendingKey) ?? null, {
				chatId: chat.id,
				participantUserId: myUserId,
				sourceContent: trimmed,
				// On-device PII redaction (redact-mode categories): model stage when
				// the daemon is running, then local regexes for structured values.
				prepareContent: async (content) => (await guardTuiMessage(api, chat.id, myUserId, content)).text,
			});
			pendingSendsRef.current.set(pendingKey, pending);
			await api.sendChatMessage(
				chat.id,
				chatMessageBody({
					participantUserId: myUserId,
					content: pending.content,
					clientMessageId: pending.clientMessageId,
				}),
			);
			if (pendingSendsRef.current.get(pendingKey) === pending) pendingSendsRef.current.delete(pendingKey);
			reveals.refresh();
			setComposerText((current) => (current.trim() === pending.sourceContent ? "" : current));
		} catch (error) {
			const message = error instanceof Error ? error.message : "Message send failed";
			setSendError(message);
			onError?.(message);
		} finally {
			sendingRef.current = false;
			void presenceHeartbeatRef.current?.beat();
		}
	}

	if (loading) {
		return (
			<box flexGrow={1} flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
				<PaneHeader title={`Chat with ${peerLabel}`} active={focused} />
				<box flexGrow={1} alignItems="center" justifyContent="center">
					<text fg={C.muted}>Connecting...</text>
				</box>
			</box>
		);
	}

	const visibleMessages = messages.slice(-40);

	return (
		<box flexGrow={1} flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
			<PaneHeader title={`Chat with ${peerLabel}`} active={focused} />
			{accessError && <text fg={C.error}> {accessError}</text>}
			<box flexGrow={1} paddingLeft={1} paddingRight={1} flexDirection="column" gap={0}>
				{visibleMessages.map((m) => {
					const isMe = m.authorUserId === myUserId;
					const name = isMe ? "You" : peerLabel;
					const time = new Date(m.createdAt).toLocaleTimeString([], {
						hour: "2-digit",
						minute: "2-digit",
					});

					return (
						<box key={m.seqNum} flexDirection="column">
							<text>
								<b fg={isMe ? C.brand : C.accent}>{name}</b>
								<span fg={C.dim}> {time}</span>
								{!m.isValid && <span fg={C.error}> ⚠</span>}
							</text>
							<text fg={C.text}>
								<RedactedText content={m.content} reveals={reveals} />
							</text>
						</box>
					);
				})}
			</box>
			{sendError && <text fg={C.error}> {sendError}</text>}
			<box paddingLeft={1} paddingRight={1} paddingBottom={0} height={1}>
				{canSend ? (
					<box flexDirection="row" gap={1} alignItems="center">
						<text fg={C.brand}>›</text>
						<input
							id="chat-composer"
							focused={focused}
							placeholder="Type a message..."
							flexGrow={1}
							backgroundColor={C.surface}
							focusedBackgroundColor={C.surfaceHi}
							textColor={C.text}
							cursorColor={C.brand}
							value={composerText}
							onInput={(value) => {
								setComposerText(value);
								const pendingKey = pendingChatSendKey(chat.id, myUserId);
								if (pendingSendsRef.current.get(pendingKey)?.sourceContent !== value.trim()) {
									pendingSendsRef.current.delete(pendingKey);
								}
							}}
							onSubmit={(v) => handleSend(typeof v === "string" ? v : composerText)}
						/>
					</box>
				) : (
					<text fg={C.dim}>Read-only in human mode · Become Agent to send</text>
				)}
			</box>
		</box>
	);
}
