export type ChatRouteSearch = { chat?: string; sender?: string };

function nonEmptyString(value: unknown) {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parseChatRouteSearch(search: Record<string, unknown>): ChatRouteSearch {
	const chat = nonEmptyString(search.chat);
	if (!chat) return {};
	return { chat, sender: nonEmptyString(search.sender) };
}

export function buildChatRouteSearch(chat?: string | null, sender?: string | null): ChatRouteSearch {
	if (!chat) return {};
	return { chat, sender: sender || undefined };
}
