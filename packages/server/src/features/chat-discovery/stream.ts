import { abortable } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import type { DiscoveryEvent } from "@server/protocol/chat-discovery";
import { discoveryBatches, type DiscoveryBatch } from "./batches";

async function authorizeBatch(
	batch: DiscoveryBatch,
	authorized: (ids: string[]) => Promise<Set<string>>,
): Promise<DiscoveryEvent[]> {
	if (batch.type === "ready") return [{ type: "ready" }];

	if (batch.resync) return [{ type: "resync" }];
	const events: DiscoveryEvent[] = [];

	if (batch.changes.some((event) => !event.chatId)) events.push({ type: "chats_changed" });
	const ids = batch.changes.flatMap((event) => (event.chatId ? [event.chatId] : []));

	if (ids.length)
		events.push(...[...(await authorized(ids))].map((chatId): DiscoveryEvent => ({ type: "chat_activity", chatId })));

	return events;
}

/** Agent discovery and human activity share the bounded advisory queue. */
export async function* discoveryEvents(
	profileId: string,
	authorized: (ids: string[]) => Promise<Set<string>>,
	signal: AbortSignal,
): AsyncGenerator<DiscoveryEvent, void> {
	for await (const batch of discoveryBatches((event) => event.profileId === profileId, signal)) {
		try {
			const evs = await abortable(authorizeBatch(batch, authorized), signal);
			require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} SRV-sse ${process.pid} ` + profileId + " " + JSON.stringify(evs) + "\n");
			yield* evs;
		} catch (error) {
			if (signal.aborted) return;
			logger.warn("chat discovery authorization failed", { profileId, ...serializeError(error) });
			yield { type: "resync" };
		}
	}
}
