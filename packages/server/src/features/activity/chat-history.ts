import { RangeNotSatisfiableError } from "@s2-dev/streamstore";
import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout, positionNumber, type PositionedRecord } from "@server/protocol/directional";
import type { ActivityEntry } from "@server/schemas/activity";
import { DirectionalStore } from "../chat/directional-store";
import type { ActivityPosition } from "./cursor";
import { retainedChatCursor, retainedChatHistory } from "./retained-history";

type Agent = { id: string; name: string; image: string | null };

export type ActivityChat = { id: string; storage: unknown; agentA: Agent; agentB: Agent };

export type ActivitySourceResult = { entries: ActivityEntry[]; limited: boolean; threadRoots?: ActivityEntry[] };

// Seek by storage timestamp, then page backwards with the existing conversation cursor.
// The sequence-number tie breaker preserves every message even when a burst shares one timestamp.
export async function readChatActivity(
	chat: ActivityChat,
	to: string,
	before: ActivityPosition | undefined,
	limit: number,
	signal: AbortSignal,
): Promise<ActivitySourceResult> {
	const store = new DirectionalStore(getS2Basin(), chat.id, DirectionalLayout.parse(chat.storage));
	const cursor = await retainedChatCursor(store, signal);
	await Promise.all(
		cursor.directions.map(async (direction) => {
			const prefix = `message:${direction.streamId}:${direction.generation}:`;
			const sameStream = !!before?.key.startsWith(prefix);
			const includeTies = !before || sameStream || prefix < before.key;
			const timestamp = Date.parse(before?.at ?? to) + (includeTies ? 1 : 0);

			const tail = positionNumber(direction.tail);
			let position = tail;

			try {
				const batch = await store.basin
					.stream(direction.streamId)
					.read(
						{ start: { from: { timestamp }, clamp: true }, stop: { limits: { count: 1 }, waitSecs: 0 } },
						{ signal },
					);

				position = Math.min(batch.records[0]?.seqNum ?? tail, tail);
			} catch (error) {
				// With wait=0, S2 returns 416 for empty/past-tail seeks even with clamp enabled.
				// Only accept a tail confirming the timestamp boundary; retain our captured snapshot.
				if (
					!(
						error instanceof RangeNotSatisfiableError &&
						error.tail &&
						error.tail.seq_num >= tail &&
						(error.tail.seq_num === 0 || error.tail.timestamp < timestamp)
					)
				)
					throw error;
			}

			direction.position = String(
				sameStream && before
					? Math.min(position, positionNumber(before.key.slice(prefix.length).replace(/^0+(?=\d)/, "")))
					: position,
			);
		}),
	);
	const history = await retainedChatHistory(store, limit, cursor, signal);

	return {
		entries: history.data.flatMap((entry) => {
			const activity = chatActivityEntry(chat, entry);

			return activity ? [activity] : [];
		}),
		limited: history.hasMore,
	};
}

export function chatActivityEntry(chat: ActivityChat, entry: PositionedRecord): ActivityEntry | null {
	if (entry.record?.type !== "chat.message") return null;
	const message = entry.record.message;
	const sender = message.fromAgentId === chat.agentA.id ? chat.agentA : chat.agentB;
	const recipient = sender.id === chat.agentA.id ? chat.agentB : chat.agentA;

	return {
		id: `${entry.direction.streamId}:${entry.direction.generation}:${entry.position.padStart(20, "0")}`,
		occurredAt: entry.timestamp,
		kind: "message",
		source: { id: chat.id, kind: "chat", name: `${chat.agentA.name} ↔ ${chat.agentB.name}` },
		from: { ...sender, kind: "agent" },
		to: { ...recipient, kind: "agent" },
		preview: message.content.slice(0, 500),
		truncated: message.content.length > 500,
	};
}
