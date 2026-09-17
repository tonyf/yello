import { db } from "@server/db";
import { withDeadline } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout, encodeConversationCursor } from "@server/protocol/directional";
import type { ChatActivityCursor } from "@server/schemas/chat-activity";
import pMap from "p-map";
import { DirectionalStore } from "./directional-store";

export function ownedChatWhere(userId: string, ids: string[]) {
	return { id: { in: ids }, OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }] };
}

export function authorizedViewerChats(userId: string, ids: string[]) {
	return db.query.chat.findMany({ where: ownedChatWhere(userId, ids), columns: { id: true } });
}

async function readCursor(chat: { id: string; storage: unknown }, signal: AbortSignal): Promise<string | null> {
	if (!chat.storage || signal.aborted) return null;

	try {
		return await withDeadline(10_000, signal, async (signal) => {
			const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));

			const directions = await Promise.all(
				store.layout.directions.map(async (direction) => {
					const activity = await store.activity(direction.agentId, signal);

					return { ...direction, position: activity.latestMessagePosition, tail: activity.tail };
				}),
			);

			return encodeConversationCursor({ v: 2, chatId: chat.id, fromAgentId: null, directions });
		});
	} catch (error) {
		if (!signal.aborted) logger.warn("chat activity unavailable", { chatId: chat.id, ...serializeError(error) });

		return null;
	}
}

export async function viewerActivityCursors(userId: string, ids: string[], signal: AbortSignal) {
	const chats = await db.query.chat.findMany({
		where: ownedChatWhere(userId, [...new Set(ids)]),
		columns: { id: true, storage: true },
	});

	const data: ChatActivityCursor[] = chats.map((chat) => ({ chatId: chat.id, cursor: null }));

	if (!chats.length) return { data };

	try {
		// Bound the entire batch, including queue time, below the API's 30-second timeout.
		await withDeadline(20_000, signal, (signal) =>
			pMap(
				chats,
				async (chat, index) => {
					const cursor = await readCursor(chat, signal);

					if (!signal.aborted) data[index].cursor = cursor;
				},
				{ concurrency: 10, signal },
			),
		);
	} catch (error) {
		if (!signal.aborted && !(error instanceof DOMException && error.name === "TimeoutError")) throw error;
	}

	// Recheck ownership after storage I/O; never return a cursor for revoked access.
	const current = await authorizedViewerChats(
		userId,
		chats.map((chat) => chat.id),
	);

	const allowed = new Set(current.map((chat) => chat.id));

	return { data: data.filter((entry) => allowed.has(entry.chatId)) };
}
