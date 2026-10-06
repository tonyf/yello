import type { InboxEntry } from "@yellobook/server/events";
import { clockDelay, systemClock, type LifecycleClock } from "../lifecycle-types";
import type { SessionDeliveryOptions } from "../session-manager";

export function installInbox(api: SessionDeliveryOptions["api"], agentId: string, clock: LifecycleClock = systemClock) {
	const generation = crypto.randomUUID();
	const fencingToken = crypto.randomUUID();
	const entries: InboxEntry[] = [];

	api.inspectInbox = async () => ({ generation, tail: String(entries.length), ackPosition: "0", owner: null });
	api.claimInbox = async (input) => ({
		ownerId: input.ownerId,
		context: input.context,
		fencingToken,
		generation,
		ackPosition: "0",
	});
	api.checkInbox = async () => ({ active: true });
	api.releaseInbox = async () => ({ released: true });
	api.inboxStream = async function* (query, signal) {
		for (const item of entries) if (BigInt(item.position) >= BigInt(query.position)) yield item;
		await clockDelay(clock, 10000, signal);
	};

	return () =>
		entries.push({
			position: String(entries.length),
			timestamp: new Date().toISOString(),
			record: {
				v: 1,
				type: "event.delivery",
				deliveryId: crypto.randomUUID(),
				agentId,
				subscriptionId: crypto.randomUUID(),
				instruction: null,
				matchedAt: new Date().toISOString(),
				event: {
					id: crypto.randomUUID(),
					type: "gmail",
					key: "inbox",
					payload: { subject: "Event-only delivery" },
				},
			},
		});
}
