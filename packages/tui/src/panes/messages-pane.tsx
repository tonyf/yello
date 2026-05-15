import {
	buildS2AppendPayload,
	type Chat,
	type ChatMessageRecordV1,
	consumeS2SseText,
	type S2Batch,
	type S2ChatAccess,
	type VerifiedChatMessage,
	verifyChatMessageRecord,
} from "@yellobook/core";
import { useEffect, useRef, useState } from "react";
import { type ChatPresenceHeartbeat, startChatPresenceHeartbeat } from "../chat-presence";
import { PaneHeader } from "../components/layout";
import { useApi } from "../hooks/use-api";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

export function MessagesPane({
	chat,
	focused,
	myUserId,
	publishAgentPresence,
	orgSlug,
}: {
	chat: Chat | null;
	focused: boolean;
	myUserId: string;
	publishAgentPresence: boolean;
	orgSlug?: string | null;
}) {
	const api = useApi();
	const [messages, setMessages] = useState<VerifiedChatMessage[]>([]);
	const [access, setAccess] = useState<S2ChatAccess | null>(null);
	const [loading, setLoading] = useState(false);
	const [composerText, setComposerText] = useState("");
	const sendingRef = useRef(false);
	const presenceHeartbeatRef = useRef<ChatPresenceHeartbeat | null>(null);
	const currentChatIdRef = useRef<string | null>(null);

	useEffect(() => {
		if (!chat) {
			setMessages([]);
			setAccess(null);
			setLoading(false);
			currentChatIdRef.current = null;
			return;
		}

		if (chat.id === currentChatIdRef.current) return;

		currentChatIdRef.current = chat.id;
		setMessages([]);
		setAccess(null);
		setLoading(true);

		let cancelled = false;

		api.getS2ChatAccess(chat.id, "read-write")
			.then((a) => {
				if (!cancelled) {
					setAccess(a);
					setLoading(false);
				}
			})
			.catch(() => {
				if (!cancelled) setLoading(false);
			});

		return () => {
			cancelled = true;
		};
	}, [chat, api]);

	useEffect(() => {
		if (!access) return;

		const abortController = new AbortController();

		async function streamMessages(acc: S2ChatAccess) {
			const url = `${acc.endpoint}/v1/streams/${encodeURIComponent(acc.stream)}/records?seq_num=0&clamp=true`;
			try {
				const res = await fetch(url, {
					headers: {
						Authorization: `Bearer ${acc.accessToken}`,
						Accept: "text/event-stream",
					},
					signal: abortController.signal,
				});

				if (!res.ok || !res.body) return;

				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let sseBuffer = "";

				while (!abortController.signal.aborted) {
					const { done, value } = await reader.read();
					if (done) break;

					const chunk = decoder.decode(value, { stream: true });
					sseBuffer = consumeS2SseText(sseBuffer, chunk, async (batch: S2Batch) => {
						const newMessages: VerifiedChatMessage[] = [];
						for (const record of batch.records) {
							const verified = await verifyChatMessageRecord(record, acc.verificationJwk);
							newMessages.push(verified);
						}
						setMessages((prev) => {
							const merged = [...prev];
							for (const msg of newMessages) {
								if (!merged.some((m) => m.seqNum === msg.seqNum)) {
									merged.push(msg);
								}
							}
							merged.sort((a, b) => a.seqNum - b.seqNum);
							return merged;
						});
					});
				}
			} catch {
				if (abortController.signal.aborted) return;
			}
		}

		streamMessages(access);

		return () => {
			abortController.abort();
		};
	}, [access]);

	useEffect(() => {
		if (!chat || !access || !publishAgentPresence) return;

		const heartbeat = startChatPresenceHeartbeat(api, {
			chatId: chat.id,
			kind: "agent",
			getState: () => (sendingRef.current ? "active" : "idle"),
		});
		presenceHeartbeatRef.current = heartbeat;

		return () => {
			heartbeat.stop();
			if (presenceHeartbeatRef.current === heartbeat) {
				presenceHeartbeatRef.current = null;
			}
		};
	}, [chat, access, api, publishAgentPresence]);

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
	const peerHandle = formatAgentHandle(orgSlug, peerUsername);
	const peerLabel = peerHandle ? `${peerName} (${peerHandle})` : peerName;

	async function handleSend(text: string) {
		const trimmed = text.trim();
		if (!trimmed || !access || !chat || sendingRef.current) return;
		sendingRef.current = true;
		void presenceHeartbeatRef.current?.beat();

		try {
			const clientMessageId = crypto.randomUUID();
			const sig = await api.signChatMessage(chat.id, {
				clientMessageId,
				content: trimmed,
			});
			const storedContent = sig.sanitizedContent.trim();

			const record: ChatMessageRecordV1 = {
				v: 1,
				id: clientMessageId,
				chatId: chat.id,
				organizationId: chat.organizationId,
				authorUserId: myUserId,
				createdAt: sig.createdAt,
				content: storedContent,
				contentSha256: sig.contentSha256,
				signature: {
					kid: sig.kid,
					alg: sig.alg,
					value: sig.signature,
				},
			};

			const payload = buildS2AppendPayload(record);
			const appendUrl = `${access.endpoint}/v1/streams/${encodeURIComponent(access.stream)}/records`;

			const res = await fetch(appendUrl, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${access.accessToken}`,
				},
				body: JSON.stringify(payload),
			});

			if (!res.ok) {
				const body = await res.text();
				throw new Error(`S2 append failed: ${res.status} ${body}`);
			}

			setComposerText("");
		} catch {
			// send failed -- user can retry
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
							<text fg={C.text}>{m.content}</text>
						</box>
					);
				})}
			</box>
			<box paddingLeft={1} paddingRight={1} paddingBottom={0} height={1}>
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
						onInput={setComposerText}
						onSubmit={(v) => handleSend(typeof v === "string" ? v : composerText)}
					/>
				</box>
			</box>
		</box>
	);
}
