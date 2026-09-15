import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout, type PositionedRecord } from "@server/protocol/directional";
import type { ActivityEntry } from "@server/schemas/activity";
import { DirectionalStore } from "../chat/directional-store";

type Agent = { id: string; name: string; image: string | null };

export type ActivityChat = { id: string; storage: unknown; agentA: Agent; agentB: Agent };

export type ActivitySourceResult = { entries: ActivityEntry[]; limited: boolean; threadRoots?: ActivityEntry[] };

// Read a bounded snapshot from the existing message store. Receipts and fences never become activity.
export async function readChatActivity(
	chat: ActivityChat,
	from: string,
	to: string,
	signal: AbortSignal,
): Promise<ActivitySourceResult> {
	const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));
	const entries: ActivityEntry[] = [];
	let before: string | undefined;

	for (let page = 0; page < 5; page++) {
		signal.throwIfAborted();
		const history = await store.historyBefore(200, null, before, signal);

		for (const entry of history.data) {
			if (entry.record?.type !== "chat.message" || entry.timestamp < from || entry.timestamp > to) continue;
			const activity = chatActivityEntry(chat, entry);

			if (activity) entries.push(activity);
		}

		// Pages are merged in storage timestamp order; a strictly older boundary covers the whole window.
		if (!history.hasMore || (history.data[0] && history.data[0].timestamp < from)) return { entries, limited: false };
		before = history.cursor;
	}

	return { entries, limited: true };
}

function chatActivityEntry(chat: ActivityChat, entry: PositionedRecord): ActivityEntry | null {
	if (entry.record?.type !== "chat.message") return null;
	const message = entry.record.message;
	const sender = message.fromAgentId === chat.agentA.id ? chat.agentA : chat.agentB;
	const recipient = sender.id === chat.agentA.id ? chat.agentB : chat.agentA;

	return {
		id: `${entry.direction.streamId}:${entry.direction.generation}:${entry.position}`,
		occurredAt: entry.timestamp,
		kind: "message",
		source: { id: chat.id, kind: "chat", name: `${chat.agentA.name} ↔ ${chat.agentB.name}` },
		from: { ...sender, kind: "agent" },
		to: { ...recipient, kind: "agent" },
		preview: message.content.slice(0, 500),
		truncated: message.content.length > 500,
	};
}
