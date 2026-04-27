import type { ChatPresenceKind, ChatPresenceState, createApiClient } from "@yellobook/core";

type ApiClient = ReturnType<typeof createApiClient>;

const DEFAULT_HEARTBEAT_MS = 10_000;

export type ChatPresenceHeartbeat = {
	clientId: string;
	beat: () => Promise<void>;
	stop: () => void;
};

export function startChatPresenceHeartbeat(
	api: ApiClient,
	input: {
		chatId: string;
		kind: ChatPresenceKind;
		getState?: () => ChatPresenceState;
		intervalMs?: number;
	},
): ChatPresenceHeartbeat {
	const clientId = `tui-${input.kind}-${crypto.randomUUID()}`;
	const intervalMs = input.intervalMs ?? DEFAULT_HEARTBEAT_MS;
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function sendHeartbeat() {
		try {
			await api.updateChatPresence(input.chatId, {
				clientId,
				kind: input.kind,
				state: input.getState?.() ?? "active",
			});
		} catch {
			// Presence is advisory; terminal chat should still work if Redis/API presence is unavailable.
		}
	}

	function schedule() {
		if (stopped) return;
		timer = setTimeout(() => {
			void sendHeartbeat().finally(schedule);
		}, intervalMs);
	}

	void sendHeartbeat().finally(schedule);

	return {
		clientId,
		beat: sendHeartbeat,
		stop() {
			if (stopped) return;
			stopped = true;
			if (timer) clearTimeout(timer);
			void api.clearChatPresence(input.chatId, clientId).catch(() => {});
		},
	};
}
