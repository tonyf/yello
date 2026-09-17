import {
	decodeConversationCursor,
	directionalEvents,
	type PositionedRecord,
} from "@yellobook/server/directional-protocol";
import type { ActivityEntry } from "./activity";
import { api, ApiError } from "./api-client";
import { pause, reconnectDelayMs, retryableChatError } from "./chat-stream";

export type ChatSubscriptionSeed = { chatId: string; cursor: string; entry: ActivityEntry };

type Callbacks = {
	connection: (connected: boolean) => void;
	message: (entry: ActivityEntry) => void;
	progress?: (chatId: string, cursor: string) => void;
};

function projectMessage(entry: PositionedRecord, previous: ActivityEntry): ActivityEntry | null {
	if (entry.record?.type !== "chat.message") return null;
	const from = entry.record.message.fromAgentId === previous.from.id ? previous.from : previous.to;
	const to = from.id === previous.from.id ? previous.to : previous.from;

	return {
		...previous,
		from,
		to,
		id: `${entry.direction.streamId}:${entry.direction.generation}:${entry.position.padStart(20, "0")}`,
		occurredAt: entry.timestamp,
		preview: entry.record.message.content.slice(0, 500),
		truncated: entry.record.message.content.length > 500,
	};
}

async function consume(
	cursors: Map<string, string>,
	previews: Map<string, ActivityEntry>,
	signal: AbortSignal,
	callbacks: Callbacks,
) {
	const response = await api.activity.chats.stream.$post(
		{ json: { chats: [...cursors].map(([chatId, cursor]) => ({ chatId, cursor })) } },
		{ init: { signal, headers: { Accept: "text/event-stream" } } },
	);

	if (!response.ok) throw new ApiError("Chat updates unavailable", response.status);
	callbacks.connection(true);

	for await (const event of directionalEvents(response, signal)) {
		signal.throwIfAborted();
		const chatId = decodeConversationCursor(event.cursor).chatId;
		const preview = previews.get(chatId);

		if (!preview) throw new Error("Unexpected chat in live stream");
		cursors.set(chatId, event.cursor);
		callbacks.progress?.(chatId, event.cursor);
		const entry = projectMessage(event.entry, preview);

		if (entry) callbacks.message(entry);
	}
}

/** Reconnect the single multiplexed connection from each chat's own last delivered cursor. */
export async function streamVisibleChats(seeds: ChatSubscriptionSeed[], signal: AbortSignal, callbacks: Callbacks) {
	const cursors = new Map(seeds.map((chat) => [chat.chatId, chat.cursor]));
	const previews = new Map(seeds.map((chat) => [chat.chatId, chat.entry]));
	let failures = 0;

	const receive = (entry: ActivityEntry) => {
		failures = 0;
		callbacks.message(entry);
	};

	while (!signal.aborted) {
		try {
			await consume(cursors, previews, signal, { ...callbacks, message: receive });
		} catch (error) {
			if (signal.aborted) return;

			if (!retryableChatError(error)) throw error;
			failures++;
		}

		callbacks.connection(false);
		await pause(reconnectDelayMs(Math.max(1, failures)), signal);
	}
}
