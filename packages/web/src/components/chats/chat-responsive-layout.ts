export function chatResponsiveVisibility(hasSelectedChat: boolean) {
	return {
		list: hasSelectedChat ? "max-md:hidden" : undefined,
		detail: hasSelectedChat ? undefined : "max-md:hidden",
	};
}

export function visibleSelectedChatId(selectedChatId: string | null, visibleChatIds: readonly string[]) {
	return selectedChatId && visibleChatIds.includes(selectedChatId) ? selectedChatId : null;
}

export function shouldPreserveRequestedChat(
	requestedChatId: string | null,
	visibleChatIds: readonly string[],
	isFetching: boolean,
) {
	return isFetching && requestedChatId !== null && !visibleChatIds.includes(requestedChatId);
}
