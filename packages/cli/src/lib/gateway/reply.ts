import type { GatewayPendingReply } from "./state.js";

export type GatewayReplySender = {
	sendChatMessage(chatId: string, message: { content: string; clientMessageId?: string }): Promise<unknown>;
};

/**
 * Deliver with a stable message id derived from the inbound batch position:
 * retries within a run and pendingReply redelivery after a crash carry the same
 * logical id, even though S2 may contain more than one physical append.
 */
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
				clientMessageId: `gateway-reply-${reply.lastSeqNum}`,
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
