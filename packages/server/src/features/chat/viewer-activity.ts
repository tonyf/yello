import { db } from "@server/db";
import { discoveryBatches, type DiscoveryBatch } from "@server/features/chat-discovery/batches";
import { abortable } from "@server/infra/abort";
import type { SSEFrame } from "@server/infra/sse";
import { authorizedViewerChats } from "./viewer-cursors";

async function ownedProfiles(userId: string) {
	const profiles = await db.query.agentProfile.findMany({ where: { userId: { eq: userId } }, columns: { id: true } });

	return new Set(profiles.map((profile) => profile.id));
}

async function activityFrames(
	userId: string,
	batch: DiscoveryBatch,
	profiles: Set<string>,
): Promise<(SSEFrame | null)[]> {
	if (batch.type === "ready") return [{ event: "ready", data: "{}" }];

	if (batch.resync) return [{ event: "resync", data: "{}" }];
	const events: SSEFrame[] = [];

	if (batch.changes.some((event) => !event.chatId && profiles.has(event.profileId)))
		events.push({ event: "chats_changed", data: "{}" });
	const ids = [...new Set(batch.changes.flatMap((event) => (event.chatId ? [event.chatId] : [])))];
	const chats = ids.length ? await authorizedViewerChats(userId, ids) : [];

	if (chats.length)
		events.push({ event: "chat_activity", data: JSON.stringify({ chatIds: chats.map((chat) => chat.id) }) });

	return events.length ? events : [null];
}

/** One subscription for the viewer; chat IDs are authorized in one query per batch. */
export async function* viewerActivityEvents(userId: string, signal: AbortSignal): AsyncGenerator<SSEFrame | null> {
	let profiles = await abortable(ownedProfiles(userId), signal);

	// Inbox hints are agent delivery signals, not chat activity.
	for await (const batch of discoveryBatches(
		(event) => !event.inbox && profiles.has(event.profileId),
		signal,
		25_000,
	)) {
		// Refresh membership on idle heartbeats and membership hints, not every message.
		if (batch.type !== "ready" && (!batch.changes.length || batch.changes.some((event) => !event.chatId)))
			profiles = await abortable(ownedProfiles(userId), signal);
		yield* await abortable(activityFrames(userId, batch, profiles), signal);
	}
}
