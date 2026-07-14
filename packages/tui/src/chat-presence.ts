import {
	ApiError,
	type ChatPresenceKind,
	type ChatPresenceState,
	type createApiClient,
	type PresenceSession,
} from "@yellobook/core";

type ApiClient = ReturnType<typeof createApiClient>;

const DEFAULT_HEARTBEAT_MS = 20_000;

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
		onError?: (message: string) => void;
	},
): ChatPresenceHeartbeat {
	const clientId = `tui-${input.kind}-${crypto.randomUUID()}`;
	let intervalMs = input.intervalMs ?? DEFAULT_HEARTBEAT_MS;
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let lease: PresenceSession | null = null;
	let token: string | null = null;
	let inFlight: Promise<void> | null = null;
	let lastError: string | null = null;

	async function sendHeartbeat() {
		if (inFlight) return inFlight;
		inFlight = sendHeartbeatOnce().finally(() => {
			inFlight = null;
		});
		return inFlight;
	}

	async function sendHeartbeatOnce() {
		try {
			if (!lease || !token) {
				lease = await api.createPresenceSession({
					state: input.getState?.() ?? "active",
					context: { chatId: input.chatId },
				});
				token = lease.token;
				intervalMs = input.intervalMs ?? lease.heartbeatIntervalSeconds * 1000;
				return;
			}
			const renewed = await api.renewPresenceSession(lease.sessionId, token, {
				state: input.getState?.() ?? "active",
				context: { chatId: input.chatId },
			});
			if (renewed.token) token = renewed.token;
			lastError = null;
		} catch (error) {
			if (error instanceof ApiError && error.status === 401) {
				lease = null;
				token = null;
			}
			const message = error instanceof Error ? error.message : "Presence update failed";
			if (message !== lastError) input.onError?.(message);
			lastError = message;
			// Presence is advisory; terminal chat should still work if Redis/API presence is unavailable.
		}
	}

	function schedule() {
		if (stopped) return;
		const jitteredIntervalMs = Math.round(intervalMs * (0.85 + Math.random() * 0.3));
		timer = setTimeout(() => {
			void sendHeartbeat().finally(schedule);
		}, jitteredIntervalMs);
	}

	void sendHeartbeat().finally(schedule);

	return {
		clientId,
		beat: sendHeartbeat,
		stop() {
			if (stopped) return;
			stopped = true;
			if (timer) clearTimeout(timer);
			const currentLease = lease;
			const currentToken = token;
			if (currentLease && currentToken) {
				void api.deletePresenceSession(currentLease.sessionId, currentToken).catch(() => {});
			}
		},
	};
}
