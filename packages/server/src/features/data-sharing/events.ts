import type { ChatControlEvent } from "@server/protocol/chat";

/**
 * Policy and grant state is read through REST and refreshed by the UI's bounded polling.
 * Server-generated advisory events cannot append as either fenced directional writer.
 */
export async function appendDataSharingEvent(_input: {
	chatId: string;
	event: ChatControlEvent;
	senderAgentId: string;
	refId?: string | null;
}) {}
