import { useCallback, useSyncExternalStore } from "react";

/**
 * Client-side unread tracking. Human reads never advance the server's agent cursors, so the
 * dashboard keeps its own per-viewer, per-chat high-water mark of seen sequence numbers in
 * localStorage. Storage failures degrade to "everything unread", never to an exception.
 */

const listeners = new Set<() => void>();

function storageKey(viewerId: string, chatId: string) {
	return `yello:chat-last-seen:${viewerId}:${chatId}`;
}

function notify() {
	for (const listener of listeners) listener();
}

export function getChatLastSeen(viewerId: string, chatId: string): number {
	try {
		const raw = window.localStorage.getItem(storageKey(viewerId, chatId));
		if (raw === null) return 0;
		const value = Number.parseInt(raw, 10);
		return Number.isSafeInteger(value) && value > 0 ? value : 0;
	} catch {
		return 0;
	}
}

/** Monotonic: a stale writer can never move the mark backwards. */
export function advanceChatLastSeen(viewerId: string, chatId: string, seqNum: number) {
	if (!Number.isSafeInteger(seqNum) || seqNum <= 0) return;
	const current = getChatLastSeen(viewerId, chatId);
	if (seqNum <= current) return;
	try {
		window.localStorage.setItem(storageKey(viewerId, chatId), String(seqNum));
	} catch {
		return;
	}
	notify();
}

/** Notifies on same-tab writes (local emitter) and cross-tab writes (storage event). */
export function subscribeChatLastSeen(listener: () => void) {
	listeners.add(listener);
	const onStorage = (event: StorageEvent) => {
		if (event.key === null || event.key.startsWith("yello:chat-last-seen:")) listener();
	};
	window.addEventListener("storage", onStorage);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", onStorage);
	};
}

export function useChatLastSeen(viewerId: string | null, chatId: string | undefined): number {
	return useSyncExternalStore(
		subscribeChatLastSeen,
		useCallback(() => (viewerId && chatId ? getChatLastSeen(viewerId, chatId) : 0), [viewerId, chatId]),
	);
}
