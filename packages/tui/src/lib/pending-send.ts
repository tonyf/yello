export type PendingChatSend = {
	chatId: string;
	sourceContent: string;
	content: string;
	clientMessageId: string;
};

export async function getOrCreatePendingChatSend(
	pending: PendingChatSend | null,
	input: {
		chatId: string;
		sourceContent: string;
		prepareContent: (content: string) => Promise<string>;
		createId?: () => string;
	},
): Promise<PendingChatSend> {
	if (pending?.chatId === input.chatId && pending.sourceContent === input.sourceContent) return pending;

	return {
		chatId: input.chatId,
		sourceContent: input.sourceContent,
		content: await input.prepareContent(input.sourceContent),
		clientMessageId: input.createId?.() ?? crypto.randomUUID(),
	};
}
