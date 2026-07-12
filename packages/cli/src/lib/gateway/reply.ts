import type { GatewayPendingReply } from "./state.js";

export type GatewayReplySender = {
	sendChatMessage(chatId: string, message: { content: string; clientMessageId: string }): Promise<unknown>;
};

/** Send one logical reply, reusing its idempotency key for every attempt. */
export async function deliverGatewayReply(
	api: GatewayReplySender,
	chatId: string,
	reply: GatewayPendingReply,
	options: { attempts?: number; retryDelayMs?: number } = {},
) {
	const attempts = options.attempts ?? 2;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			await api.sendChatMessage(chatId, {
				content: reply.content,
				clientMessageId: reply.clientMessageId,
			});
			return true;
		} catch {
			if (attempt < attempts) await sleep(options.retryDelayMs ?? 2000);
		}
	}
	return false;
}

function sleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
