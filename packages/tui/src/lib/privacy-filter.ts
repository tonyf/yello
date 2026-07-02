/**
 * TUI-side wiring for the on-device privacy filter (YELLO-56). One shared
 * client per process, with short-lived health and per-chat mode caches so the
 * send path never blocks on a dead socket or refetches policy per keystroke.
 * The daemon itself is shared and detached — starting/stopping it from the
 * command palette affects other CLI/TUI sessions too, by design.
 */
import {
	type ChatPermissionsSource,
	type GuardedChatMessage,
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
const modesCache = new Map<string, { at: number; modes: PiiModes | undefined }>();

/** Drop cached modes for a chat (grant/permission control events). */
export function invalidateChatPiiModes(chatId: string) {
	modesCache.delete(chatId);
}

async function chatPiiModes(api: ChatPermissionsSource, chatId: string): Promise<PiiModes | undefined> {
	const cached = modesCache.get(chatId);
	if (cached && Date.now() - cached.at < MODES_TTL_MS) return cached.modes;
	const modes = await api
		.getChatPermissions(chatId)
		.then((result) => result.modes ?? undefined)
		.catch(() => undefined);
	modesCache.set(chatId, { at: Date.now(), modes });
	return modes;
}

/**
 * Guard one outbound message. Mirrors the web guard: only redact-mode
 * categories are redacted, and every failure fails open to the server
 * sanitizer.
 */
export async function guardTuiMessage(
	api: ChatPermissionsSource,
	chatId: string,
	content: string,
): Promise<GuardedChatMessage> {
	if (!(await privacyFilterHealthy())) return { text: content, redacted: false, filterActive: false };
	const modes = await chatPiiModes(api, chatId);
	const guarded = await redactOutboundText(client, modes, content);
	return { ...guarded, filterActive: true };
}
