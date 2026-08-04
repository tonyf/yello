/**
 * Local optimistic and blocked sends are owned by one chat participant. Keying
 * the runtime by both chat and sender makes React discard that session-local
 * state before another managed participant can see or retry it.
 */
export function senderScopedChatRuntimeKey(chatId: string, senderAgentId: string | null) {
	return `${chatId}:${senderAgentId ?? "sender-unselected"}`;
}
