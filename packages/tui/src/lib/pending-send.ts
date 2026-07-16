export type PendingChatSend = {
	chatId: string;
	participantUserId: string;
	sourceContent: string;
	content: string;
	clientMessageId: string;
};

export function pendingChatSendKey(chatId: string, participantUserId: string) {
	return JSON.stringify([chatId, participantUserId]);
}

export async function getOrCreatePendingChatSend(
	pending: PendingChatSend | null,
	input: {
		chatId: string;
		participantUserId: string;
		sourceContent: string;
		prepareContent: (content: string) => Promise<string>;
		createId?: () => string;
	},
): Promise<PendingChatSend> {
	if (
		pending?.chatId === input.chatId &&
		pending.participantUserId === input.participantUserId &&
		pending.sourceContent === input.sourceContent
	) {
		return pending;
	}

	return {
		chatId: input.chatId,
		participantUserId: input.participantUserId,
		sourceContent: input.sourceContent,
		content: await input.prepareContent(input.sourceContent),
		clientMessageId: input.createId?.() ?? crypto.randomUUID(),
	};
}
