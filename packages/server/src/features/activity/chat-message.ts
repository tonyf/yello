import { db } from "@server/db";
import { DirectionalStore } from "@server/features/chat/directional-store";
import { authorizedViewerChats, ownedChatWhere } from "@server/features/chat/viewer-cursors";
import { withDeadline } from "@server/infra/abort";
import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout } from "@server/protocol/directional";
import { HTTPException } from "hono/http-exception";

/** Resolve the existing Activity identity to one record, without reading conversation history. */
export async function chatActivityMessage(userId: string, chatId: string, entryId: string, signal: AbortSignal) {
	const chat = await db.query.chat.findFirst({
		where: ownedChatWhere(userId, [chatId]),
		columns: { id: true, storage: true },
	});

	if (!chat?.storage) throw new HTTPException(404, { message: "Message not found" });
	const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));
	const direction = store.layout.directions.find((d) => entryId.startsWith(`${d.streamId}:${d.generation}:`));

	if (!direction) throw new HTTPException(404, { message: "Message not found" });
	const suffix = entryId.slice(`${direction.streamId}:${direction.generation}:`.length);
	const position = Number(suffix);

	if (!/^\d{20}$/.test(suffix) || !Number.isSafeInteger(position + 1))
		throw new HTTPException(400, { message: "Invalid message identity" });

	const content = await withDeadline(8_000, signal, async (readSignal) => {
		if (position >= Number(await store.tail(direction, readSignal)))
			throw new HTTPException(404, { message: "Message not found" });

		for await (const entry of store.scan(direction, String(position), String(position + 1), readSignal)) {
			if (entry.record?.type === "chat.message") return entry.record.message.content;
		}

		throw new HTTPException(404, { message: "Message not found" });
	});

	// Ownership may change while storage is being read, just as it can during feed reads.
	if (!(await authorizedViewerChats(userId, [chatId])).length)
		throw new HTTPException(404, { message: "Message not found" });
	signal.throwIfAborted();

	return { content };
}
