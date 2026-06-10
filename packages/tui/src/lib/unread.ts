export type UnreadState = {
	hasUnread: boolean;
	unreadCount: number;
};

const READ_STATE: UnreadState = { hasUnread: false, unreadCount: 0 };

/**
 * Computes unread state for a chat from the latest known seq num and the viewer's read cursor.
 * Seq nums are 0-based; a `null` cursor means the viewer has read nothing.
 */
export function computeUnread(
	latestSeqNum: number | null | undefined,
	lastReadSeqNum: number | null | undefined,
): UnreadState {
	if (latestSeqNum === null || latestSeqNum === undefined) return READ_STATE;
	const cursor = lastReadSeqNum ?? -1;
	const unreadCount = Math.max(0, latestSeqNum - cursor);
	return unreadCount > 0 ? { hasUnread: true, unreadCount } : READ_STATE;
}

/**
 * Extracts the viewer's read cursor from either chat response shape:
 * chat detail carries a `readCursors` map (userId -> lastReadSeqNum), the chat list
 * carries the caller's own `lastReadSeqNum`.
 */
export function readCursorForViewer(
	chat: { readCursors?: Record<string, number>; lastReadSeqNum?: number | null },
	viewerUserId: string,
): number | null {
	const fromMap = chat.readCursors?.[viewerUserId];
	if (typeof fromMap === "number") return fromMap;
	return typeof chat.lastReadSeqNum === "number" ? chat.lastReadSeqNum : null;
}

/** Latest seq num among signature-verified messages, or null when none verify. */
export function latestValidSeqNum(messages: ReadonlyArray<{ seqNum: number; isValid: boolean }>): number | null {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.isValid) return message.seqNum;
	}
	return null;
}

/** Next unread chat after the current one, wrapping around the ordered list. */
export function nextUnreadChatId(
	orderedChatIds: readonly string[],
	unreadByChatId: Record<string, UnreadState | undefined>,
	currentChatId: string | null,
): string | null {
	if (orderedChatIds.length === 0) return null;
	const currentIndex = currentChatId ? orderedChatIds.indexOf(currentChatId) : -1;
	for (let offset = 1; offset <= orderedChatIds.length; offset += 1) {
		const chatId = orderedChatIds[(currentIndex + offset) % orderedChatIds.length];
		if (chatId && chatId !== currentChatId && unreadByChatId[chatId]?.hasUnread) return chatId;
	}
	return null;
}
