import type { BoardCaller } from "./board";
import type { BoardNotification } from "./replica";

export function recipientKey(caller: BoardCaller) {
	return `${caller.userId}:${caller.agentId ?? "human"}`;
}
export type NotificationInboxes = Map<string, Map<string, BoardNotification>>;
export function indexNotification(inboxes: NotificationInboxes, notification: BoardNotification) {
	const key = recipientKey({ userId: notification.recipientUserId, agentId: notification.recipientAgentId });
	let inbox = inboxes.get(key);
	if (!inbox) {
		inbox = new Map();
		inboxes.set(key, inbox);
	}
	inbox.set(notification.id, notification);
}
export function indexNotifications(notifications: Iterable<BoardNotification>): NotificationInboxes {
	const inboxes: NotificationInboxes = new Map();
	for (const notification of notifications) indexNotification(inboxes, notification);
	return inboxes;
}

/** Candidate and dismissal reads are bounded. Confirmed dismissals are monotonic,
 * so remove them from this derived inbox to avoid rescanning them on later polls.
 * The canonical notification map remains intact for replay and snapshots. */
export async function readNotificationInbox(
	inbox: Map<string, BoardNotification> | undefined,
	readIds: (ids: string[]) => Promise<Set<string>>,
	limit = 101,
) {
	if (!inbox) return [];
	const iterator = inbox.values();
	const result: BoardNotification[] = [];
	while (result.length < limit) {
		const batch: BoardNotification[] = [];
		while (batch.length < limit - result.length) {
			const next = iterator.next();
			if (next.done) break;
			batch.push(next.value);
		}
		if (!batch.length) break;
		const dismissed = await readIds(batch.map((n) => n.id));
		for (const notification of batch) {
			if (dismissed.has(notification.id)) inbox.delete(notification.id);
			else result.push(notification);
		}
	}
	return result;
}
