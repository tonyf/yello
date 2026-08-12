import { type ChatPermissionsSource, guardChatMessage } from "@yellobook/core";

export type GatewayReplyGuardResult =
	| { ok: true; text: string; redacted: boolean; modelActive: boolean }
	| { ok: false };

/**
 * Guard one outbound gateway reply through the same on-device PII pipeline as
 * `yello chats send`. Unlike interactive sends, the gateway is autonomous:
 * when the chat's PII modes cannot be read (a revoked key, server errors),
 * nobody is watching the terminal to notice raw text going out — so the reply
 * is withheld instead of failing open. One retry absorbs transient fetch
 * failures.
 */
export async function guardGatewayReply(
	api: ChatPermissionsSource,
	chatId: string,
	senderAgentId: string,
	content: string,
	options: { retryDelayMs?: number; permissionsTimeoutMs?: number } = {},
): Promise<GatewayReplyGuardResult> {
	for (const attempt of [1, 2]) {
		const guarded = await guardChatMessage(api, chatId, senderAgentId, content, {
			permissionsTimeoutMs: options.permissionsTimeoutMs,
		}).catch(() => null);
		if (guarded?.filterActive) {
			return { ok: true, text: guarded.text, redacted: guarded.redacted, modelActive: guarded.modelActive };
		}
		if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 2000));
	}
	return { ok: false };
}
