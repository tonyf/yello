import type { ConversationMessage } from "@/lib/chat-stream";

const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** Time sections span both speakers; sender runs also break at the unread divider. */
export function chatMessageGroups(events: ConversationMessage[], firstUnreadId?: string) {
	const timeStarts = events.map((event, index) => {
		const previous = events[index - 1];

		if (!previous) return true;
		const currentTime = new Date(event.message.signature.createdAt);
		const previousTime = new Date(previous.message.signature.createdAt);

		return (
			currentTime.toDateString() !== previousTime.toDateString() ||
			currentTime.getTime() - previousTime.getTime() > GROUP_WINDOW_MS
		);
	});

	const senderStarts = events.map(
		(event, index) =>
			timeStarts[index] ||
			event.id === firstUnreadId ||
			event.message.fromAgentId !== events[index - 1]?.message.fromAgentId,
	);

	return events.map((_, index) => ({
		startsTimeGroup: timeStarts[index],
		isFirstInGroup: senderStarts[index],
		isLastInGroup: senderStarts[index + 1] ?? true,
	}));
}
