import { decodeConversationCursor, encodeConversationCursor } from "@yellobook/server/directional-protocol";
import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

const storageKey = (viewerId: string, chatId: string) => `yello:chat-last-seen-v2:${viewerId}:${chatId}`;

export function getChatLastSeen(viewerId: string, chatId: string): string | null {
	try {
		return window.localStorage.getItem(storageKey(viewerId, chatId));
	} catch {
		return null;
	}
}

/** Human reading state is separate from agent ACKs and advances each direction independently. */
export function advanceChatLastSeen(viewerId: string, chatId: string, cursor: string) {
	try {
		const next = decodeConversationCursor(cursor),
			raw = getChatLastSeen(viewerId, chatId),
			previous = raw ? decodeConversationCursor(raw) : null;

		for (const d of next.directions) {
			const old = previous?.directions.find((o) => o.streamId === d.streamId && o.generation === d.generation);

			if (old && BigInt(old.position) > BigInt(d.position)) {
				d.position = old.position;
				d.tail = old.tail;
			}
		}

		const encoded = encodeConversationCursor(next);

		if (encoded === raw) return;
		window.localStorage.setItem(storageKey(viewerId, chatId), encoded);

		for (const listener of listeners) listener();
	} catch {
		/* Storage is advisory. */
	}
}

export function subscribeChatLastSeen(listener: () => void) {
	listeners.add(listener);
	const onStorage = () => listener();
	window.addEventListener("storage", onStorage);

	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", onStorage);
	};
}

export function useChatLastSeen(viewerId: string | null, chatId: string | undefined) {
	return useSyncExternalStore(
		subscribeChatLastSeen,
		useCallback(() => (viewerId && chatId ? getChatLastSeen(viewerId, chatId) : null), [viewerId, chatId]),
	);
}

export function messageIsUnread(
	entry: { streamId: string; generation: string; position: string },
	seen: string | null,
) {
	if (!seen) return false;

	try {
		const old = decodeConversationCursor(seen).directions.find(
			(d) => d.streamId === entry.streamId && d.generation === entry.generation,
		);

		return !old || BigInt(entry.position) >= BigInt(old.position);
	} catch {
		return false;
	}
}
