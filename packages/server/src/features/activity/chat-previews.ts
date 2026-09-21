import { db } from "@server/db";
import { DirectionalStore, DirectionalError, decodeRecord } from "@server/features/chat/directional-store";
import { authorizedViewerChats, ownedChatWhere } from "@server/features/chat/viewer-cursors";
import { withDeadline } from "@server/infra/abort";
import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout, encodeConversationCursor, positionNumber } from "@server/protocol/directional";
import type { ActivityChatSnapshot } from "@server/schemas/activity";
import { HTTPException } from "hono/http-exception";
import pMap from "p-map";
import type { z } from "zod";
import { chatActivityEntry } from "./chat-history";
import { enrichParticipants } from "./index";
import { DroppedChatHistoryError, retainedChatCursor, retainedChatHistory } from "./retained-history";

/** Only visible cards ask for previews; a failed chat must not block the other cards. */
export async function chatPreviews(userId: string, ids: string[], signal: AbortSignal) {
	const chats = await db.query.chat.findMany({
		where: ownedChatWhere(userId, [...new Set(ids)]),
		columns: { id: true, storage: true },
		with: { agentA: true, agentB: true },
	});

	const data: z.infer<typeof ActivityChatSnapshot>["data"] = chats.map((chat) => ({
		chatId: chat.id,
		available: false,
		entry: null,
		cursor: null,
	}));

	const dropped = new Set<string>();

	try {
		await withDeadline(20_000, signal, (deadline) =>
			pMap(
				chats,
				async (chat, index) => {
					try {
						const page = await withDeadline(8_000, deadline, async (readSignal) => {
							const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));
							const cursor = await retainedChatCursor(store, readSignal);

							for (const direction of cursor.directions) direction.position = direction.tail;

							return retainedChatHistory(store, 1, cursor, readSignal);
						});

						if (!deadline.aborted)
							data[index] = {
								chatId: chat.id,
								available: true,
								cursor: page.liveCursor,
								entry: page.data[0] ? chatActivityEntry(chat, page.data[0]) : null,
							};
					} catch (error) {
						if (error instanceof DroppedChatHistoryError) dropped.add(chat.id);
						// The per-card unavailable result retains the last preview and allows retry.
					}
				},
				{ concurrency: 6, signal: deadline },
			),
		);
	} catch (error) {
		signal.throwIfAborted();

		if (!(error instanceof DOMException && error.name === "TimeoutError")) throw error;
	}

	const allowed = new Set((await authorizedViewerChats(userId, ids)).map((chat) => chat.id));
	const visible = data.filter((chat) => allowed.has(chat.chatId) && !dropped.has(chat.chatId));
	await enrichParticipants(visible.flatMap((chat) => (chat.entry ? [chat.entry] : [])));

	return { data: visible };
}

type Subscription = { chatId: string; cursor: string };

type Frame = { event: string; id?: string; data: string };

/** One browser connection, two S2 read sessions per subscribed chat. */
export async function prepareChatSubscription(userId: string, requested: Subscription[], signal: AbortSignal) {
	const ids = [...new Set(requested.map((chat) => chat.chatId))];

	const chats = await db.query.chat.findMany({
		where: ownedChatWhere(userId, ids),
		columns: { id: true, storage: true },
	});

	if (chats.length !== ids.length) throw new HTTPException(403, { message: "Chat access changed. Refresh previews." });
	const cursors = new Map(requested.map((chat) => [chat.chatId, chat.cursor]));

	return Promise.all(
		chats.map(async (chat) => {
			const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));
			await retainedChatCursor(store, signal);
			const cursor = await store.cursor(null, cursors.get(chat.id), signal);

			return { store, cursor };
		}),
	);
}

export async function pipeChatSubscription(
	chats: Awaited<ReturnType<typeof prepareChatSubscription>>,
	signal: AbortSignal,
	write: (frame: Frame) => Promise<void>,
) {
	// Serialize output and await each write. Each upstream session can hold at most one pending frame.
	let queue = Promise.resolve();
	await Promise.all(
		chats.flatMap(({ store, cursor }) =>
			cursor.directions.map(async (direction) => {
				const session = await store.basin.stream(direction.streamId).readSession(
					{
						start: { from: { seqNum: positionNumber(direction.position) }, clamp: false },
					},
					{ signal },
				);

				for await (const raw of session) {
					signal.throwIfAborted();

					if (String(raw.seqNum) !== direction.position) throw new DirectionalError("history_gap");
					const entry = decodeRecord(store.chatId, direction, raw);
					queue = queue.then(async () => {
						signal.throwIfAborted();
						direction.position = String(BigInt(entry.position) + 1n);
						direction.tail = direction.position;
						await write({
							event: entry.record?.type === "chat.message" ? "message" : "receipt",
							id: encodeConversationCursor(cursor),
							data: JSON.stringify(entry),
						});
					});
					await queue;
				}
			}),
		),
	);
}
