import type { GatewayPendingReply } from "./state.js";

export type GatewayPreparedReply = Omit<GatewayPendingReply, "content"> & { unguardedContent: string };

export type GatewayReplySender = {
	sendChatMessage(chatId: string, message: { content: string; clientMessageId: string }): Promise<unknown>;
};

/** Convert an in-memory runner result into the only reply shape allowed in durable state. */
export async function guardGatewayReplyForPersistence(
	reply: GatewayPreparedReply,
	guard: (content: string) => Promise<string | null>,
): Promise<GatewayPendingReply | null> {
	const content = await guard(reply.unguardedContent);
	if (content === null) return null;
	return {
		clientMessageId: reply.clientMessageId,
		content,
		lastSeqNum: reply.lastSeqNum,
		sessionId: reply.sessionId,
	};
}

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
