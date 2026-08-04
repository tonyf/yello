/**
 * TUI-side wiring for the on-device privacy filter (YELLO-56). One shared
 * client per process, with short-lived health and per-chat mode caches so the
 * send path never blocks on a dead socket or refetches policy per keystroke.
 * The daemon itself is shared and detached — starting/stopping it from the
 * command palette affects the model stage for other CLI/TUI sessions too, by
 * design. Regex redaction still runs locally without the daemon.
 */
import {
	type ChatPermissionsSource,
	type GuardedChatMessage,
	getChatPiiModesWithDeadline,
	type PiiModes,
	PrivacyFilterClient,
	redactOutboundText,
} from "@yellobook/core";

const client = new PrivacyFilterClient();

const HEALTH_TTL_MS = 10_000;
let health = { at: 0, ok: false };

/** Cached daemon health; `force` bypasses the cache (palette actions, polling). */
export async function privacyFilterHealthy(force = false): Promise<boolean> {
	const now = Date.now();
	if (!force && now - health.at < HEALTH_TTL_MS) return health.ok;
	const ok = await client.health(300);
	health = { at: now, ok };
	return ok;
}

const MODES_TTL_MS = 60_000;
const modesCache = new Map<string, { at: number; modes: PiiModes }>();

function modesCacheKey(chatId: string, senderAgentId: string) {
	return `${chatId}\0${senderAgentId}`;
}

/** Drop cached modes for a chat (grant/permission control events). */
export function invalidateChatPiiModes(chatId: string, senderAgentId?: string) {
	if (senderAgentId) {
		modesCache.delete(modesCacheKey(chatId, senderAgentId));
		return;
	}
	const prefix = `${chatId}\0`;
	for (const key of modesCache.keys()) {
		if (key.startsWith(prefix)) modesCache.delete(key);
	}
}

async function chatPiiModes(
	api: ChatPermissionsSource,
	chatId: string,
	senderAgentId: string,
): Promise<PiiModes | undefined> {
	const key = modesCacheKey(chatId, senderAgentId);
	const cached = modesCache.get(key);
	if (cached && Date.now() - cached.at < MODES_TTL_MS) return cached.modes;
	const modes = await getChatPiiModesWithDeadline(api, chatId, undefined, senderAgentId);
	if (!modes) return undefined;
	modesCache.set(key, { at: Date.now(), modes });
	return modes;
}

/**
 * Guard one outbound message. Mirrors the web guard: only redact-mode
 * categories are redacted. If the model daemon is healthy, model spans run
 * first; deterministic regex redaction runs after that and does not require
 * the daemon.
 */
export async function guardTuiMessage(
	api: ChatPermissionsSource,
	chatId: string,
	senderAgentId: string,
	content: string,
): Promise<GuardedChatMessage> {
	const modes = await chatPiiModes(api, chatId, senderAgentId).catch(() => undefined);
	if (!modes) return { text: content, redacted: false, filterActive: false, modelActive: false, regexActive: false };
	const modelActive = await privacyFilterHealthy();
	const guarded = await redactOutboundText(client, modes, content, { modelEnabled: modelActive });
	return { ...guarded, filterActive: true, modelActive, regexActive: true };
}
